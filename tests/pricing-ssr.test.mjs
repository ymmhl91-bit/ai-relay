// 定价页「看得见」测试：真把字段渲染成 HTML，再断言用户能看到什么
//
// 为什么必须做这个：
//   之前两轮 bug 都是「后端对了，但页面上看不到 / 一保存就丢」。
//   只做源码 grep 断言（如「代码里有 cacheWrite 字符串」）证明不了用户能看见，
//   因为字符串可能落在人到不了的分支里。
//
// 做法：
//   1) esbuild 打包 Pricing.tsx → cjs（依赖链含 CJS 包，esm 会残留 require）
//   2) 补最小 DOM 垫片（i18n 在模块顶层读 localStorage/navigator）
//   3) react-dom/server 真渲染 PricingFieldsGrid（纯展示组件，无 store/无请求/无 effect）
//   4) 断言输出 HTML 里有 4 个输入框、含「缓存写入 / 缓存读取」、value 是元/M 数值
//
// 注意：整页 <Pricing /> 在 SSR 下渲染不出模型卡片——pricingRows 是在 useEffect 里
// 赋值的，而服务端不执行 effect。所以「卡片里能不能看见缓存框」只能靠渲染
// PricingFieldsGrid 来证明，这也是把它从页面里抽出来的原因。
//
// 运行：node tests/pricing-ssr.test.mjs

import { build } from "esbuild";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const FRONTEND = join(ROOT, "frontend");

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`); }
};

// ---------- 最小浏览器全局垫片 ----------
// i18n 的 detectLanguage() 在模块顶层执行，读 localStorage 与 navigator.language。
// Node 里没有 localStorage，require 打包产物时直接 ReferenceError。环境无 jsdom，
// 这里补最小实现，够 i18n 初始化即可。
const makeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
    key: (i) => (Array.from(map.keys())[i] ?? null),
    get length() { return map.size; },
  };
};

const installDomShims = () => {
  const define = (name, value) => {
    try { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); }
    catch { try { globalThis[name] = value; } catch { /* 只读就放弃 */ } }
  };
  if (typeof globalThis.localStorage === "undefined") define("localStorage", makeStorage());
  if (typeof globalThis.sessionStorage === "undefined") define("sessionStorage", makeStorage());
  if (typeof globalThis.navigator === "undefined" || !globalThis.navigator.language) {
    define("navigator", { language: "zh-CN", languages: ["zh-CN"], userAgent: "node-ssr" });
  }
  if (typeof globalThis.window === "undefined") define("window", globalThis);
  if (typeof globalThis.document === "undefined") {
    define("document", {
      documentElement: { lang: "zh-CN", dir: "ltr" },
      addEventListener() {}, removeEventListener() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      createElement() { return { style: {}, setAttribute() {}, appendChild() {} }; },
      body: { appendChild() {}, removeChild() {} },
      head: { appendChild() {}, removeChild() {} },
    });
  }
  if (typeof globalThis.matchMedia === "undefined") {
    define("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
};

installDomShims();

// 从真实语言包取文案，避免测试里硬编码「缓存写入」而与产品文案脱节
const readLocale = (lang) => {
  const raw = readFileSync(join(FRONTEND, `src/i18n/locales/${lang}.json`), "utf8");
  return JSON.parse(raw);
};
// 模拟 i18next 的 t()：按 "pricing.fieldCacheRead" 逐段下钻取值
const makeT = (locale) => (key) => {
  const parts = key.split(".");
  let node = locale;
  for (const part of parts) {
    if (node == null) return key;
    node = node[part];
  }
  return typeof node === "string" ? node : key;
};

let workDir = null;

const main = async () => {
  // 产物必须落在 frontend 目录内，否则 Node 从 /tmp 解析不到 react
  workDir = mkdtempSync(join(FRONTEND, ".ssr-tmp-"));
  const outfile = join(workDir, "pricing.cjs");

  await build({
    entryPoints: [join(FRONTEND, "src/pages/Pricing.tsx")],
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile,
    logLevel: "silent",
    jsx: "automatic",
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
    loader: { ".css": "empty", ".svg": "empty" },
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
    nodePaths: [join(FRONTEND, "node_modules")],
  });

  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRequire } = await import("node:module");
  const require = createRequire(join(FRONTEND, "package.json"));
  const mod = require(outfile);

  const PricingFieldsGrid = mod.PricingFieldsGrid;
  const buildFieldMeta = mod.buildFieldMeta;
  check("导出 PricingFieldsGrid 组件", typeof PricingFieldsGrid === "function");
  check("导出 buildFieldMeta", typeof buildFieldMeta === "function");

  if (typeof PricingFieldsGrid !== "function" || typeof buildFieldMeta !== "function") {
    console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
    process.exitCode = 1;
    return;
  }

  console.log("\n=== 1. 字段元数据（决定渲染几个输入框）===");
  const zhCN = readLocale("zh-CN");
  const t = makeT(zhCN);
  const meta = buildFieldMeta(t);
  const keys = meta.map((m) => m.key);
  const labels = meta.map((m) => m.label);
  console.log(`  字段: ${keys.join(", ")}`);
  console.log(`  文案: ${labels.join(" / ")}`);
  check("共 4 个价格字段", keys.length === 4, String(keys.length));
  check("含 input", keys.includes("input"));
  check("含 output", keys.includes("output"));
  check("含 cacheWrite", keys.includes("cacheWrite"));
  check("含 cacheRead", keys.includes("cacheRead"));
  check("cacheWrite 文案非空且非键名", labels[2] && labels[2] !== "pricing.fieldCacheWrite", labels[2]);
  check("cacheRead 文案非空且非键名", labels[3] && labels[3] !== "pricing.fieldCacheRead", labels[3]);

  console.log("\n=== 2. 真渲染桌面端：用户能看见缓存字段 ===");
  // 模拟线上真实数据：glm-5.3 输入 1.6 / 输出 5.6 / 缓存读 0.4（元 / M tokens）
  const card = { model: "trae-cn/glm-5.3", input: 1.6, output: 5.6, cacheWrite: 0, cacheRead: 0.4 };
  let htmlDesktop = "";
  let errDesktop = null;
  try {
    htmlDesktop = renderToStaticMarkup(
      React.createElement(PricingFieldsGrid, { card, fieldMeta: meta, variant: "desktop" }),
    );
  } catch (e) { errDesktop = e; }
  check("桌面端渲染不抛异常", errDesktop === null, errDesktop ? String(errDesktop).slice(0, 160) : "");

  if (htmlDesktop) {
    console.log(`  渲染长度: ${htmlDesktop.length} 字符`);
    const inputCount = (htmlDesktop.match(/<input/g) || []).length;
    check("桌面端渲染出 4 个输入框", inputCount === 4, String(inputCount));
    for (const label of labels) {
      check(`HTML 含标签「${label}」`, htmlDesktop.includes(label));
    }
    // 值必须是元/M，不能是原始 rate（0.4 而不是 400）
    check("cacheRead 输入框 value=0.4（元/M，非原始 rate 400）",
      /value="0\.4"/.test(htmlDesktop), htmlDesktop.match(/value="[^"]*"/g)?.join(" "));
    check("input 输入框 value=1.6", /value="1\.6"/.test(htmlDesktop));
    check("输出框 value=5.6", /value="5\.6"/.test(htmlDesktop));
  }

  console.log("\n=== 3. 真渲染移动端 ===");
  let htmlMobile = "";
  let errMobile = null;
  try {
    htmlMobile = renderToStaticMarkup(
      React.createElement(PricingFieldsGrid, { card, fieldMeta: meta, variant: "mobile" }),
    );
  } catch (e) { errMobile = e; }
  check("移动端渲染不抛异常", errMobile === null, errMobile ? String(errMobile).slice(0, 160) : "");
  if (htmlMobile) {
    const inputCount = (htmlMobile.match(/<input/g) || []).length;
    check("移动端渲染出 4 个输入框", inputCount === 4, String(inputCount));
    check("移动端含「缓存读取」", htmlMobile.includes(labels[3]));
  }

  console.log("\n=== 4. 三语言文案齐全（用户切语言也不能丢字段）===");
  for (const lang of ["zh-CN", "zh-TW", "en"]) {
    const loc = readLocale(lang);
    const m = buildFieldMeta(makeT(loc));
    const okAll = m.every((f) => typeof f.label === "string" && f.label.length > 0 && !f.label.startsWith("pricing."));
    check(`${lang} 四个字段文案齐全`, okAll && m.length === 4, m.map((x) => x.label).join(","));
  }

  console.log("\n=== 5. 整页组件仍可挂载（无 QueryClient 时应明确失败而非静默）===");
  // 这条只确认导出存在、不会因为我们的抽取而崩掉构建；整页渲染需要 Provider，
  // 而 SSR 不跑 effect、拿不到 pricingRows，所以不对整页做「卡片可见」断言。
  check("整页 Pricing 仍导出", typeof (mod.Pricing || mod.default) === "function");

  console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
  if (fail > 0) process.exitCode = 1;
};

main()
  .catch((e) => {
    console.error("执行异常：", e);
    process.exitCode = 1;
  })
  .finally(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });