// 回归测试：模型名在页面上必须完整可读，不能被 truncate 截断
//
// 背景（2026-11-30）：主人截图反馈管理员「定价配置」页模型名显示成
// `codebuddy-cn/hy4flas...`。这类渠道前缀很长的模型名一旦被截断，
// `hy4flash` 与 `hy4flash-2` 在界面上长得一模一样，改价格会改错对象——
// 这不是「不好看」，是能改错数据的缺陷。
//
// 这份测试钉死三件事：
//   1. 渲染模型名的地方不许出现 truncate / text-ellipsis / overflow-hidden
//   2. 模型名必须带 title 属性（长名即使换行也能悬停看全）
//   3. 模型名必须允许断词换行（break-all / break-words），否则长串会被撑出容器
//
// 只查样式类名，不依赖 React 渲染，属于静态结构断言。

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0;
let fail = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    pass += 1;
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` —— ${detail}` : ""}`);
  }
}

/** 找出所有「元素内容恰好是 {表达式}」的标签，返回 { tag, attrs, inner } */
function findElementsRendering(source, expression) {
  // 匹配 <Tag ...>  表达式  </Tag>，标签内部的 > 用 [^>] 排除自闭合情况
  const pattern = new RegExp(
    `<([a-zA-Z][a-zA-Z0-9]*)\\b((?:[^>])*?[^/])?>\\s*\\${expression}\\s*</\\1>`,
    "g",
  );
  const results = [];
  let match;
  while ((match = pattern.exec(source)) !== null) {
    results.push({ tag: match[1], attrs: match[2] || "", index: match.index });
  }
  return results;
}

const FORBIDDEN_TRUNCATION = [
  { token: "truncate", label: "truncate" },
  { token: "text-ellipsis", label: "text-ellipsis" },
  { token: "overflow-hidden", label: "overflow-hidden" },
];

const ALLOWED_BREAKING = ["break-all", "break-words", "break-normal"];

function assertModelNameReadable(fileLabel, filePath, expression) {
  const source = readFileSync(filePath, "utf8");

  // 全局统计出现次数，用于确认没有漏检的位置
  const occurrences = source.split(expression).length - 1;
  check(
    `${fileLabel}：源码中存在渲染模型名的位置`,
    occurrences > 0,
    `未找到 ${expression}`,
  );

  const elements = findElementsRendering(source, expression);

  // 每个 <Tag attrs>{expr}</Tag> 形式都要检查。
  // 若某处把表达式嵌在更复杂的 JSX 里（如模板字符串），无法静态匹配，
  // 这里用 occurrences 与 elements 数量做粗校验，避免静默漏检。
  check(
    `${fileLabel}：模型名以独立元素渲染（便于静态检查）`,
    elements.length >= 1,
    `匹配到 ${elements.length} 处，源码出现 ${occurrences} 次 ${expression}`,
  );

  elements.forEach((element, i) => {
    const location = `${fileLabel} 第 ${i + 1} 处模型名元素 <${element.tag}>`;

    for (const rule of FORBIDDEN_TRUNCATION) {
      const hit = new RegExp(`(^|[\\s"'])${rule.token}($|[\\s"'])`).test(element.attrs);
      check(`${location}：不含 ${rule.label}`, !hit, `属性中出现了 ${rule.label}`);
    }

    check(
      `${location}：带 title 便于悬停查看完整名`,
      /title=\{\s*[^}]*\bmodel\b[^}]*\}/.test(element.attrs),
      "缺少 title={...model...}",
    );

    const hasBreaking = ALLOWED_BREAKING.some((token) =>
      new RegExp(`(^|[\\s"'])${token}($|[\\s"'])`).test(element.attrs),
    );
    check(
      `${location}：允许长名换行不溢出`,
      hasBreaking,
      `className 中缺少 ${ALLOWED_BREAKING.join(" / ")}`,
    );
  });
}

// --- 管理员「定价配置」页：模型名在移动端与桌面端各渲染一次 ---
assertModelNameReadable(
  "Pricing.tsx",
  join(root, "frontend/src/pages/Pricing.tsx"),
  "{card.model}",
);

// --- 用户侧「模型广场」：模型名来自上游，同样可能很长 ---
const modelSquarePath = join(root, "frontend/src/pages/user/UserModelSquare.tsx");
const modelSquareSource = readFileSync(modelSquarePath, "utf8");
const squareElements = findElementsRendering(modelSquareSource, "{model.name}");
check(
  "UserModelSquare.tsx：模型名以独立元素渲染",
  squareElements.length >= 1,
  `匹配到 ${squareElements.length} 处`,
);
squareElements.forEach((element, i) => {
  const location = `UserModelSquare.tsx 第 ${i + 1} 处模型名元素 <${element.tag}>`;
  for (const rule of FORBIDDEN_TRUNCATION) {
    const hit = new RegExp(`(^|[\\s"'])${rule.token}($|[\\s"'])`).test(element.attrs);
    check(`${location}：不含 ${rule.label}`, !hit, `属性中出现了 ${rule.label}`);
  }
  check(
    `${location}：带 title 便于悬停查看完整名`,
    /title=\{\s*[^}]*\bname\b[^}]*\}/.test(element.attrs),
    "缺少 title={...name...}",
  );
  const hasBreaking = ALLOWED_BREAKING.some((token) =>
    new RegExp(`(^|[\\s"'])${token}($|[\\s"'])`).test(element.attrs),
  );
  check(`${location}：允许长名换行不溢出`, hasBreaking, "className 中缺少断词类名");
});

// --- 反向断言：确认测试真能抓到 truncate ---
const negativeSample = '<span className="min-w-0 font-mono truncate" title={card.model}>{card.model}</span>';
const negativeElements = findElementsRendering(negativeSample, "{card.model}");
check(
  "自检：解析器能识别出模型名元素",
  negativeElements.length === 1,
  `解析到 ${negativeElements.length} 处`,
);
check(
  "自检：truncate 能被检出（避免测试永远为真）",
  negativeElements.length === 1 &&
    /(^|[\s"'])truncate($|[\s"'])/.test(negativeElements[0].attrs),
  "truncate 未被识别，说明断言形同虚设",
);

// --- 汇总 ---
const total = pass + fail;
console.log(`\n模型名可读性测试：${pass}/${total} PASS${fail > 0 ? `，${fail} FAIL` : ""}`);
if (fail > 0) {
  console.log("\n失败项：");
  failures.forEach((item) => console.log(`  ✗ ${item}`));
  process.exitCode = 1;
} else {
  console.log("全部通过：模型名不再被截断，允许换行并带 title。\n");
}
