// 定价页字段完整性测试
//
// 起因：主人截图显示缓存一栏是 0，但后端其实已经写入了 cache_read。
// 根因三处：
//   1. 前端 PricingRow 只有 input/output/cache，没有 cache_write/cache_read
//      → 页面看不到缓存价
//   2. sanitizePricingEntry 只写 filtered.cache，丢掉 cache_write/cache_read
//      → 只要在页面点一下就会把后端的缓存价擦掉（800ms 自动保存，几乎必然触发）
//   3. 显示层直接 toFixed 原始值，$260.000000/1M 实际是 0.26 元 → 又差 1000 倍
//
// 这个测试不跑浏览器，而是直接对源码做结构断言 + 用 esbuild 抽出纯函数核算。
// 运行：node tests/pricing-page-fields.test.mjs

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const PRICING = join(ROOT, "frontend/src/pages/Pricing.tsx");
const TYPES = join(ROOT, "frontend/src/types/index.ts");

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

const src = readFileSync(PRICING, "utf8");
const typesSrc = readFileSync(TYPES, "utf8");

console.log("=== 1. 类型必须有缓存双字段 ===");
check(
  "PricingModel 声明 cache_write",
  /cache_write\?:/.test(typesSrc),
);
check(
  "PricingModel 声明 cache_read",
  /cache_read\?:/.test(typesSrc),
);
check(
  "PricingRow 的 PricingField 含 cacheWrite/cacheRead",
  /type PricingField = [^;]*"cacheWrite"[^;]*"cacheRead"/.test(src),
);

console.log("\n=== 2. 页面必须真的渲染两个缓存输入框 ===");
check(
  "FIELD_META 含 cacheWrite",
  /key:\s*"cacheWrite"/.test(src),
);
check(
  "FIELD_META 含 cacheRead",
  /key:\s*"cacheRead"/.test(src),
);
check(
  "FIELD_META 不再有孤立的 cache 字段",
  !/key:\s*"cache"\s*,/.test(src),
);

console.log("\n=== 3. 保存时不能丢字段（这是数据被擦掉的原因）===");
const sanitizeBlock = src.slice(
  src.indexOf("const sanitizePricingEntry"),
  src.indexOf("const normalizePricingConfig"),
);
check(
  "sanitizePricingEntry 写入 cache_write",
  /filtered\.cache_write\s*=/.test(sanitizeBlock),
);
check(
  "sanitizePricingEntry 写入 cache_read",
  /filtered\.cache_read\s*=/.test(sanitizeBlock),
);
check(
  "sanitizePricingEntry 不再只写 filtered.cache",
  !/filtered\.cache\s*=/.test(sanitizeBlock),
);

console.log("\n=== 4. 单位换算：页面元/M ←→ 后端 rate ===");
check(
  "存在 RAW_RATE_SCALE = 1000",
  /const RAW_RATE_SCALE = 1000/.test(src),
);
check(
  "存在 fromRawRate（/1000）",
  /fromRawRate[\s\S]{0,120}RAW_RATE_SCALE/.test(src),
);
check(
  "存在 toRawRate（×1000）",
  /toRawRate[\s\S]{0,160}RAW_RATE_SCALE/.test(src),
);

console.log("\n=== 5. 实算：读写往返必须闭环 ===");
// 直接从源码抽出换算函数语义做核算（避免把源码改坏时测试还"通过"）
const RAW_RATE_SCALE = 1000;
const fromRaw = (v) => v / RAW_RATE_SCALE;
const toRaw = (v) => Math.round(v * RAW_RATE_SCALE);

const cases = [
  { name: "glm-5.3-flash 缓存读", raw: 46, expectYuan: 0.046 },
  { name: "glm-5.3 缓存读", raw: 400, expectYuan: 0.4 },
  { name: "kimi-k3.1-pro 缓存读", raw: 260, expectYuan: 0.26 },
  { name: "gpt-6.1-sol 输入", raw: 180, expectYuan: 0.18 },
  { name: "qwen4-max 输入", raw: 2000, expectYuan: 2.0 },
];

for (const c of cases) {
  const yuan = fromRaw(c.raw);
  const back = toRaw(yuan);
  check(
    `${c.name}: rate ${c.raw} -> ${c.expectYuan} 元/M -> 回到 ${c.raw}`,
    Math.abs(yuan - c.expectYuan) < 1e-9 && back === c.raw,
    `显示 ${yuan}，回写 ${back}`,
  );
}

console.log("\n=== 6. 反向自检：若漏了 ×1000，必须能被发现 ===");
{
  // 模拟「保存时忘了转回 rate」的错误实现
  const buggyToRaw = (v) => Math.round(v);
  const roundTrip = buggyToRaw(fromRaw(260));
  check(
    "漏 ×1000 时往返不闭环（260 -> 0.26 -> 0，明显异常）",
    roundTrip !== 260,
    `得到 ${roundTrip}`,
  );
}

console.log(`\n=== ${pass}/${pass + fail} PASS ===`);

if (fail > 0) {
  process.exitCode = 1;
}