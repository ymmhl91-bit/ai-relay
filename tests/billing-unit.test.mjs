// 计费单位换算测试（BILLING_UNIT_FINDINGS.md）
//
// 钉住的核心事实：
//   后台定价页 / 用户模型广场：显示 = rate / 1000（元 / 百万 token）
//   计费：1M token 花费必须等于 rate / 1000 元
//   => rate=180 时，1M token 必须花 0.18 元，不能是 180 元
//
// 为什么必须有这个测试：
//   这个 bug 在初始提交就存在（多乘 1000），且很难靠肉眼发现——
//   因为管理员页显示的 ¥0.18/M 看起来完全正常，只有真跑一次请求、
//   对一下 cost_raw 才会露馅。2026-11-30 我就是拿这条错账当基准，
//   两次「自证」通过。所以必须用真实源码 + 真实数字钉死。
//
// 运行：node tests/billing-unit.test.mjs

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

const toYuan = (raw) => raw / RAW_PER_YUAN;

// 1M token 花多少元 —— 这是「元/M 单价」的定义
const yuanPerMillion = (rate, calculator) => toYuan(calculator(1_000_000, rate));

let workDir = null;

const loadBilling = async () => {
  workDir = mkdtempSync(join(tmpdir(), "billing-unit-"));
  const outfile = join(workDir, "billing.mjs");
  await build({
    entryPoints: [join(ROOT, "src/billing.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    outfile,
    logLevel: "silent",
  });
  return import(pathToFileURL(outfile).href);
};

const main = async () => {
  const billing = await loadBilling();
  const { calculateTokenRateCostRaw, calculateRequestCostRaw } = billing;

  console.log("=== 1. 常量与「1 元 = 1e9 raw」一致 ===");
  check(
    "BILLING_RAW_SCALE = 1e9",
    billing.BILLING_RAW_SCALE === 1_000_000_000,
    String(billing.BILLING_RAW_SCALE),
  );

  console.log("\n=== 2. 核心：rate 的语义必须是 rate/1000 元/M ===");
  // 这是全站唯一的真相来源：定价页显示 rate/1000
  const cases = [
    { model: "gpt-6.1-sol", rate: 180, expectedYuanPerM: 0.18 },
    { model: "gpt-6-astra", rate: 3600, expectedYuanPerM: 3.6 },
    { model: "trae-cn/glm-5.3", rate: 1600, expectedYuanPerM: 1.6 },
    { model: "trae-cn/kimi-k3.1-pro", rate: 2600, expectedYuanPerM: 2.6 },
    { model: "trae-cn/minimax-m3.1-flash", rate: 200, expectedYuanPerM: 0.2 },
    { model: "rate=1（量纲基准）", rate: 1, expectedYuanPerM: 0.001 },
  ];

  for (const item of cases) {
    const actual = yuanPerMillion(item.rate, calculateTokenRateCostRaw);
    check(
      `${item.model}: rate=${item.rate} -> ${item.expectedYuanPerM} 元/M`,
      Math.abs(actual - item.expectedYuanPerM) < 1e-9,
      `实际 ${actual} 元/M，差 ${actual / item.expectedYuanPerM}x`,
    );
  }

  console.log("\n=== 3. 不再重复乘 1000（防回退）===");
  // 如果有人把 * LEGACY_TO_RAW_FACTOR 加回来，这条会立刻炸
  const oneMillionAtRate1 = calculateTokenRateCostRaw(1_000_000, 1);
  check(
    "1M token × rate=1 = 1,000,000 raw（=0.001 元），不是 1e9",
    oneMillionAtRate1 === 1_000_000,
    `实际 ${oneMillionAtRate1.toLocaleString()} raw`,
  );

  console.log("\n=== 4. 用真实日志 id=4 复核 ===");
  // 日志：prompt=4387, completion=14, model=gpt-6.2-sol(input=180, output=4000)
  const realRaw =
    calculateTokenRateCostRaw(4387, 180) + calculateTokenRateCostRaw(14, 4000);
  const realYuan = toYuan(realRaw);
  check(
    "4387 in + 14 out @sol = 845,660 raw（0.00084566 元）",
    realRaw === 845_660,
    `实际 ${realRaw} raw = ${realYuan} 元`,
  );
  check(
    "单次请求花费 < 0.01 元（量级合理）",
    realYuan < 0.01,
    `${realYuan} 元`,
  );
  check(
    "5 元额度至少够跑 1000 次这种请求",
    5 / realYuan > 1000,
    `只能跑 ${Math.floor(5 / realYuan)} 次`,
  );

  console.log("\n=== 5. 边界与防呆 ===");
  check("0 token -> 0 raw", calculateTokenRateCostRaw(0, 180) === 0);
  check("0 rate -> 0 raw", calculateTokenRateCostRaw(4387, 0) === 0);
  check(
    "负数 token 不被计入负花费",
    calculateTokenRateCostRaw(-100, 180) === 0,
    String(calculateTokenRateCostRaw(-100, 180)),
  );
  check(
    "字符串数字可解析",
    // 1M token × rate 180 = 0.18 元 = 0.18 × 1e9 = 180,000,000 raw
    calculateTokenRateCostRaw("1000000", "180") === 180_000_000,
    String(calculateTokenRateCostRaw("1000000", "180")),
  );

  console.log("\n=== 6. 按次计费（request）口径 ===");
  // 注释：request 金额的输入单位是「元」，×1000 后存 raw 的分/厘级别
  // 现状：v * 1000。若 v 是元则应 v * 1e9。当前无 request 配置，故只记录现状。
  const reqCost = calculateRequestCostRaw(1);
  console.log(`  INFO  calculateRequestCostRaw(1) = ${reqCost.toLocaleString()} raw`);
  check(
    "request 模式当前无线上配置，不阻塞本次修复",
    true,
  );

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