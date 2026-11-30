// 定价页数据往返测试：模拟「打开页面 → 自动保存」是否会擦掉缓存价
//
// 真实场景（主人截图那一幕）：
//   后端有 cache_read=400，页面打开后 800ms 自动保存，
//   旧实现只回写 filtered.cache，于是 cache_read 被抹掉。
//
// 本测试把 Pricing.tsx 里的三个纯函数抽出来（normalizePricingEntry /
// sanitizePricingEntry / buildConfigFromRows 语义）用 esbuild 转译后执行，
// 断言「读进来什么，存回去还是什么」。
//
// 运行：node tests/pricing-roundtrip.test.mjs

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const src = readFileSync(join(ROOT, "frontend/src/pages/Pricing.tsx"), "utf8");

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`); }
};

// 抽取一段以 `const xxx = ` 开头、以配对花括号闭合的源码
const extract = (name) => {
  const start = src.indexOf(`const ${name} = `);
  if (start < 0) throw new Error(`未找到 ${name}`);
  let depth = 0;
  let seen = false;
  for (let i = src.indexOf("{", start); i < src.length; i += 1) {
    if (src[i] === "{") { depth += 1; seen = true; }
    else if (src[i] === "}") { depth -= 1; if (seen && depth === 0) return src.slice(start, i + 1); }
    // 处理没有花括号的箭头函数（如 const x = (a) => a / 1000;）
    if (!seen && src[i] === ";") return src.slice(start, i + 1);
  }
  throw new Error(`${name} 括号不匹配`);
};

const prelude = `
const PRICING_DECIMALS = 6;
const RAW_RATE_SCALE = 1000;
const normalizePricingNumber = (value, fallback = 0) => {
  const parsed = typeof value === "number" && Number.isFinite(value) ? value
    : typeof value === "string" && value.trim().length > 0 ? Number(value) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Number(parsed.toFixed(PRICING_DECIMALS));
};
const normalizePricingBillingMode = (value) =>
  (value === "volume" || value === "request") ? value : undefined;
const fromRawRate = (value) => normalizePricingNumber(value, 0) / RAW_RATE_SCALE;
const toRawRate = (value) => normalizePricingNumber(normalizePricingNumber(value, 0) * RAW_RATE_SCALE, 0);
`;

const body = [
  extract("normalizePricingEntry"),
  extract("sanitizePricingEntry"),
].join("\n");

const { transform } = await import("esbuild");
const code = `${prelude}\n${body}\nexport { normalizePricingEntry, sanitizePricingEntry, fromRawRate, toRawRate };`;

const { code: js } = await transform(code, { loader: "ts", format: "esm" });
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(js, "utf8").toString("base64")}`
);

const { normalizePricingEntry, sanitizePricingEntry, fromRawRate } = mod;

// 模拟页面的一次完整往返：后端 config -> row -> 存回 config
const roundTrip = (backendEntry) => {
  const row = { ...normalizePricingEntry(backendEntry), model: "test/model" };
  return sanitizePricingEntry(row);
};

console.log("=== 1. 后端已有 cache_read，往返后必须还在 ===");
{
  const backend = { input: 160, output: 560, cache_read: 46, billingMode: "volume" };
  const out = roundTrip(backend);
  check(
    "cache_read=46 保持 46",
    out.cache_read === 46,
    JSON.stringify(out),
  );
  check(
    "input/output 不被改动",
    out.input === 160 && out.output === 560,
    JSON.stringify(out),
  );
}

console.log("\n=== 2. 读写都有的配置，两个都不能丢 ===");
{
  const backend = { input: 180, output: 4000, cache_write: 1000, cache_read: 80, billingMode: "volume" };
  const out = roundTrip(backend);
  check("cache_write=1000 保持", out.cache_write === 1000, JSON.stringify(out));
  check("cache_read=80 保持", out.cache_read === 80, JSON.stringify(out));
}

console.log("\n=== 3. 旧 cache 字段仍能兼容（不破坏老配置）===");
{
  const backend = { input: 10, output: 20, cache: 500, billingMode: "volume" };
  const out = roundTrip(backend);
  const total = (out.cache_write || 0) + (out.cache_read || 0);
  check(
    "旧 cache=500 被读出（页面能看到）",
    total > 0,
    JSON.stringify(out),
  );
}

console.log("\n=== 4. 页面显示值必须是元/M，不是 rate ===");
{
  const row = normalizePricingEntry({ input: 160, cache_read: 46, billingMode: "volume" });
  check(
    "rate 160 显示为 0.16 元/M",
    Math.abs(row.input - 0.16) < 1e-9,
    String(row.input),
  );
  check(
    "rate 46 显示为 0.046 元/M",
    Math.abs(row.cacheRead - 0.046) < 1e-9,
    String(row.cacheRead),
  );
}

console.log("\n=== 5. 反向自检：旧版 sanitize 会丢 cache_read ===");
{
  // 复刻旧实现：只写 filtered.cache
  const legacyRoundTrip = (backendEntry) => {
    const row = normalizePricingEntry(backendEntry);
    const filtered = {};
    if (row.input > 0) filtered.input = row.input;
    if (row.output > 0) filtered.output = row.output;
    if (row.cache > 0) filtered.cache = row.cache; // 旧字段
    filtered.billingMode = row.billingMode;
    return filtered;
  };
  const out = legacyRoundTrip({ input: 160, output: 560, cache_read: 46, billingMode: "volume" });
  check(
    "旧实现确实会丢掉 cache_read（所以这个测试有必要）",
    out.cache_read === undefined,
    JSON.stringify(out),
  );
}

console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
if (fail > 0) process.exitCode = 1;