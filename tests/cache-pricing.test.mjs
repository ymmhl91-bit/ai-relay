// 缓存计费测试（越权范围外，属计费正确性）
//
// 钉住的事：
//   1. 只配 cache_read → 按读价计费，绝不被另一侧"同值代入"拉高
//   2. 读写都配 → 折中 (w+r)/2*0.7
//   3. 旧 cache 字段 → 退化为 cache*0.7（兼容老配置）
//   4. 缓存费 = cached_tokens × cacheRate，量纲与 input/output 一致
//
// 为什么必须有：上一版 resolveCacheRate 在只填 cache_read 时
// 会把 cache_read 同时当成 write 和 read 求平均，等于自己平均自己，
// 然后还乘 0.7 —— 用户填的读价永远无法按原样生效。
//
// 运行：node tests/cache-pricing.test.mjs

import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = new URL("..", import.meta.url).pathname;

let pass = 0;
let fail = 0;

const check = (name, condition, detail = "") => {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`);
  }
};

const RAW_PER_YUAN = 1_000_000_000;

// rate → 元/M（页面显示口径：rate / 1000）
const rateToYuanPerM = (rate) => rate / 1000;

let workDir = null;

const load = async (entry) => {
  if (!workDir) {
    workDir = mkdtempSync(join(tmpdir(), "cache-pricing-"));
  }
  const outfile = join(workDir, `${entry.replace(/\W/g, "_")}.mjs`);
  await build({
    entryPoints: [join(ROOT, entry)],
    bundle: true,
    format: "esm",
    platform: "neutral",
    outfile,
    logLevel: "silent",
  });
  return import(pathToFileURL(outfile).href);
};

const main = async () => {
  const billing = await load("src/billing.ts");
  const { calculateTokenRateCostRaw } = billing;

  // resolveCacheRate 是模块私有函数，通过 calculateUsageCost 无法单独调；
  // 用一份与源码同构的引用执行来验证语义会变成"复述判断"，
  // 因此这里改为从源码文本提取函数体并求值 —— 确保测的是真实代码。

  const { readFileSync } = await import("node:fs");
  const src = readFileSync(join(ROOT, "src/admin/token_utils.ts"), "utf8");

  const start = src.indexOf("const resolveCacheRate = (");
  if (start < 0) {
    console.error("无法在源码中定位 resolveCacheRate");
    process.exit(1);
  }
  // 从函数起点找到与之配对的结束 "};"
  let depth = 0;
  let end = -1;
  let seenBrace = false;
  for (let i = src.indexOf("{", start); i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "{") {
      depth += 1;
      seenBrace = true;
    } else if (ch === "}") {
      depth -= 1;
      if (seenBrace && depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) {
    console.error("resolveCacheRate 函数体括号不匹配");
    process.exit(1);
  }

  const fnSource = src.slice(start, end);
  // 用 esbuild 真正转译 TS（正则剥类型不可靠：参数类型、返回类型、as 断言都会漏）
  const { transform } = await import("esbuild");
  const wrapper = `${fnSource}\nexport { resolveCacheRate };`;
  const { code } = await transform(wrapper, { loader: "ts", format: "esm" });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`
  );
  const resolveCacheRate = mod.resolveCacheRate;

  console.log("=== 1. 只配 cache_read：必须按读价生效 ===");
  // sol 官方读 0.08 元/M → rate = 80
  {
    const rate = resolveCacheRate({ cache_read: 80 });
    check(
      "只配 cache_read=80 -> rate 就是 80",
      rate === 80,
      `实际 ${rate}`,
    );
    check(
      "换算成元/M 恰为 0.08（不被 0.7 打折、不被写入价拉高）",
      Math.abs(rateToYuanPerM(rate) - 0.08) < 1e-9,
      `${rateToYuanPerM(rate)} 元/M`,
    );
  }

  console.log("\n=== 2. 读写都配：折中 (w+r)/2*0.7 ===");
  {
    // sol 写 1000、读 80 → (1000+80)/2*0.7 = 378
    const rate = resolveCacheRate({ cache_write: 1000, cache_read: 80 });
    check(
      "sol 写1000 读80 -> 378",
      rate === 378,
      `实际 ${rate}`,
    );
    check(
      "换算成 0.378 元/M（与源码注释一致）",
      Math.abs(rateToYuanPerM(rate) - 0.378) < 1e-9,
      `${rateToYuanPerM(rate)}`,
    );
  }
  {
    // astra 写 4000、读 180 → (4000+180)/2*0.7 = 1463
    const rate = resolveCacheRate({ cache_write: 4000, cache_read: 180 });
    check(
      "astra 写4000 读180 -> 1463",
      rate === 1463,
      `实际 ${rate}`,
    );
  }

  console.log("\n=== 3. 旧 cache 字段兼容 ===");
  {
    const rate = resolveCacheRate({ cache: 1000 });
    check(
      "旧 cache=1000 -> 700（= cache*0.7，老配置行为不变）",
      rate === 700,
      `实际 ${rate}`,
    );
  }

  console.log("\n=== 4. 未配置 / 零值 ===");
  check("空对象 -> undefined", resolveCacheRate({}) === undefined);
  check("cache_read=0 -> undefined", resolveCacheRate({ cache_read: 0 }) === undefined);
  check(
    "只配 cache_write=1000 -> 1000（无读价时按写价）",
    resolveCacheRate({ cache_write: 1000 }) === 1000,
    String(resolveCacheRate({ cache_write: 1000 })),
  );

  console.log("\n=== 5. 缓存费量纲与 input 一致 ===");
  {
    // 3566 个缓存 token，读价 80 → 3566*80 = 285,280 raw = 0.00028528 元
    const cacheRaw = calculateTokenRateCostRaw(3566, 80);
    check(
      "3566 cached tokens @rate80 = 285,280 raw",
      cacheRaw === 285_280,
      String(cacheRaw),
    );
    check(
      "折合 0.00028528 元（量级合理）",
      Math.abs(cacheRaw / RAW_PER_YUAN - 0.00028528) < 1e-12,
      String(cacheRaw / RAW_PER_YUAN),
    );
    check(
      "缓存单价必须低于输入价（否则用户不如不用缓存）",
      calculateTokenRateCostRaw(1000, 80) < calculateTokenRateCostRaw(1000, 180),
    );
  }

  console.log(`\n=== ${pass}/${pass + fail} PASS ===`);

  if (workDir) {
    rmSync(workDir, { recursive: true, force: true });
  }

  if (fail > 0) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error("测试执行异常：", error);
  process.exitCode = 1;
});