// 渠道标识不出现在任何响应里（红线：STAGE3_CONTRACT.md:143）
//
// 为什么需要这条测试：
//   契约原文写「channel_keys 绝不能出现在任何响应里 —— 用户拿到渠道 key 就能绕过计费」。
//   但代码里存在三种「换个名字把它送出去」的路径，而且都不报错：
//     1) 创建 Key 的响应体直接带 channelKeys（每次创建必现，网络面板可读）
//     2) Key 列表的供应商名回落成 channel key（未配 name 时）
//     3) 模型广场的渠道名回落成 channel key、tag 从 key 切后缀
//   只测「接口 200」发现不了这三条，必须断言响应字段名与回落逻辑。
//
// 做法：从源码抽取实际构造响应的代码块，逐条断言不含渠道标识外传路径。
// 运行：node tests/channel-key-leak.test.mjs

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), "utf8");

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`); }
};

const tokenApi = read("src/user/token_api.ts");
const modelsApi = read("src/user/models_api.ts");

// 取某个函数/代码块：从 startMarker 到下一个 occurrences 的 endMarker
const sliceBetween = (src, startMarker, endMarker, fromIndex = 0) => {
  const start = src.indexOf(startMarker, fromIndex);
  if (start < 0) return "";
  const end = src.indexOf(endMarker, start + startMarker.length);
  return end < 0 ? src.slice(start) : src.slice(start, end);
};

console.log("=== 1. 创建 Key 的响应体不带 channelKeys ===");
// 定位 createMyToken 里的成功返回块
const createReturn = sliceBetween(tokenApi, "// 唯一一次返回完整 key", "// DELETE /api/user/token/:id");
check("能找到创建 Key 的返回块", createReturn.length > 0, `${createReturn.length} 字符`);
// 只看「作为字段被赋值」的形态（channelKeys, 或 channelKeys:），不看注释。
// 注释里提到 channelKeys 是必要的，它解释了为什么必须删；把注释也算违规会让测试逼人删掉说明。
const assignedAsField = /(^|\n)\s*channelKeys\s*[,:]/.test(createReturn);
check("返回对象不把 channelKeys 当字段输出", !assignedAsField,
  createReturn.match(/\n\s*channelKeys\s*[,:].{0,30}/)?.[0] || "");
check("返回块含 key（唯一一次明文）", /\bkey,/.test(createReturn));
check("返回块含 id（供删除定位）", /\bid:/.test(createReturn));

console.log("\n=== 2. 供应商显示名不回落成渠道 key ===");
const displayNameFn = sliceBetween(tokenApi, "const fetchChannelDisplayNames = async (", "return names;");
check("能找到 fetchChannelDisplayNames", displayNameFn.length > 0, `${displayNameFn.length} 字符`);
// 回落写法有三种形态，必须都覆盖：
//   ① 三元 else 分支：cond ? x : row.key;
//   ② 逻辑或：        x || row.key
//   ③ 直接赋值：      names[k] = row.key;
// 上一版只写了 ①③，于是 `displayName || row.key` 这种最常见的形式被漏掉了——
// 反向自检时它没被抓出来，说明断言本身有洞。
const badFallbacks = [
  /:\s*row\.key\s*;/,          // 三元 else 分支
  /\|\|\s*row\.key\b/,         // 逻辑或回落（最常见）
  /=\s*row\.key\s*;/,          // 直接赋值
];
const hit = badFallbacks.find((re) => re.test(displayNameFn));
check("未配 name 时不回落成 row.key", !hit, hit ? String(hit) : "");
check("使用中性占位文案", /UNNAMED_CHANNEL_LABEL/.test(displayNameFn));

console.log("\n=== 3. 模型广场渠道名与徽标不泄露渠道 key ===");
check("models_api 定义了中性占位常量", /const UNNAMED_CHANNEL_LABEL\s*=\s*["']/.test(modelsApi));
check("channelName 不再写成 config.name || row.key",
  !/channelName:\s*config\.name\s*\|\|\s*row\.key/.test(modelsApi));
check("channelName 走 displayName 归一化", /channelName\s*=\s*displayName\s*\|\|\s*UNNAMED_CHANNEL_LABEL/.test(modelsApi));

const buildTagFn = sliceBetween(modelsApi, "const buildTag = (", "};");
check("能找到 buildTag", buildTagFn.length > 0, `${buildTagFn.length} 字符`);
check("buildTag 不再从渠道 key 切后缀", !/lastIndexOf\(["']-["']\)/.test(buildTagFn),
  buildTagFn.match(/lastIndexOf[^)]*\)/)?.[0] || "");
// 取 buildTag 的参数列表。注意不能写 /buildTag\s*\(/：真实代码是
// `const buildTag = (channelRef: string, ...)`，中间隔着 " = "，
// 那个正则永远匹配不到，断言就成了恒真——上一版就是这么假通过的。
const buildTagParams = (src) => {
  const m = src.match(/buildTag\s*(?:=[^(]*)?\(\s*([^)]*)\)/);
  return m ? m[1] : null;
};
check("能取出 buildTag 参数列表", buildTagParams(modelsApi) !== null);
check("buildTag 不再接收 channelKey 参数",
  !/\bchannelKey\b/.test(buildTagParams(modelsApi) || ""),
  buildTagParams(modelsApi) || "");
check("未命名时徽标用 channelRef 短摘要", /channelRef\.slice\(0,\s*\d+\)/.test(buildTagFn));

console.log("\n=== 4. 列表响应仍是逐字段白名单（不展开 tokenData）===");
const listBlock = sliceBetween(tokenApi, "const data = rows.map((row) => {", "return c.json({ success: true, data });");
check("能找到列表构造块", listBlock.length > 0);
check("没有展开 tokenData（...tokenData）", !/\.\.\.\s*tokenData/.test(listBlock));
check("key 经过 maskApiKey 打码", /key:\s*maskApiKey\(row\.key\)/.test(listBlock));
check("channelNames 只输出名称映射结果", /channelNames:\s*channelKeys\.map/.test(listBlock));

console.log("\n=== 5. 反向自检：把泄露写法塞回去，测试必须挂 ===");
// 直接对断言函数做一次注入验证，证明这些断言不是恒真
const fakeBad1 = "names[row.key] = config.name.trim() ? config.name.trim() : row.key;";
const fakeBad1b = "names[row.key] = displayName || row.key;";
const fakeBad2 = "const buildTag = (channelKey, channelName) => { const i = channelKey.lastIndexOf(\"-\"); return channelKey.slice(i + 1); };";
check("回落 row.key 会被 badFallbacks 捕获",
  badFallbacks.some((re) => re.test(fakeBad1)));
// 逻辑或写法单独验一次：这正是上一版漏掉、反向自检时没被抓出来的那个洞
check("逻辑或回落（|| row.key）会被 badFallbacks 捕获",
  badFallbacks.some((re) => re.test(fakeBad1b)));
// 自检必须走与主断言完全相同的逻辑，否则就是「自检一套、主断言另一套」的假自信
check("切后缀写法会被 buildTag 断言捕获",
  /lastIndexOf\(["']-["']\)/.test(fakeBad2) && /\bchannelKey\b/.test(buildTagParams(fakeBad2) || ""),
  `params=${buildTagParams(fakeBad2)}`);

console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
if (fail > 0) process.exitCode = 1;