// 管理端「字段名对不上」测试：后端给了，前端读不到
//
// 为什么需要：
//   这类 bug 不会报错、不会 500，界面上只是**空着**。光看接口返回 200 永远发现不了。
//   历史上已经出现过一次（bug A），这次是反向翻版：后端给 tokenCount，前端读 keyCount。
//
// 断言方式：
//   1) 后端实际返回的字段名（从源码里读响应构造）
//   2) 前端类型声明与渲染代码读取的字段名
//   3) 两者必须一致；并且「前端读的字段名」必须能在后端响应里找到
//
// 运行：node tests/admin-field-alignment.test.mjs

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

const adminApi = read("src/admin/user_admin_api.ts");
const adminTypes = read("frontend/src/types/admin-panel.ts");
const usersPage = read("frontend/src/pages/Users.tsx");

console.log("=== 1. 后端「Key 数」字段名 ===");
// 从响应构造块里取实际字段名
const responseHasTokenCount = /\btokenCount\s*:/.test(adminApi);
const responseHasKeyCount = /\bkeyCount\s*:/.test(adminApi);
console.log(`  后端: tokenCount=${responseHasTokenCount} keyCount=${responseHasKeyCount}`);
check("后端响应用 tokenCount", responseHasTokenCount);
check("后端响应没有 keyCount", !responseHasKeyCount);

console.log("\n=== 2. 前端类型声明与后端一致 ===");
const typeBlock = adminTypes.slice(
  adminTypes.indexOf("keyCount") >= 0 ? adminTypes.indexOf("keyCount") - 200 : 0,
  adminTypes.length,
);
check("类型声明里没有 keyCount", !/\bkeyCount\s*:/.test(adminTypes),
  adminTypes.match(/.{0,30}keyCount.{0,30}/)?.[0] || "");
check("类型声明里有 tokenCount", /\btokenCount\s*:/.test(adminTypes));

console.log("\n=== 3. 页面渲染读的字段 ===");
check("Users.tsx 渲染 user.tokenCount", /\{user\.tokenCount\}/.test(usersPage),
  usersPage.match(/\{user\.\w*[Cc]ount\}/g)?.join(",") || "");
check("Users.tsx 不再渲染 user.keyCount", !/\{user\.keyCount\}/.test(usersPage));

console.log("\n=== 4. 反向自检：把旧写法塞回去，断言必须挂 ===");
const fakeOldType = "    keyCount: number;";
const fakeOldPage = "<TableCell>{user.keyCount}</TableCell>";
check("旧类型声明会被捕获", /\bkeyCount\s*:/.test(fakeOldType));
check("旧渲染写法会被捕获", /\{user\.keyCount\}/.test(fakeOldPage));

console.log("\n=== 5. 渠道级定价 schema 必须认缓存双价 ===");
const channelApi = read("src/admin/channel_api.ts");
// 只取 model_pricing 的 zod 子对象
const mpStart = channelApi.indexOf("model_pricing: z.record");
check("能找到 model_pricing schema", mpStart > 0);
const mpBlock = channelApi.slice(mpStart, channelApi.indexOf("})).optional()", mpStart) + 15);
console.log(`  schema 片段长度: ${mpBlock.length}`);
check("schema 认 cache", /\bcache\s*:/.test(mpBlock));
check("schema 认 cache_write", /\bcache_write\s*:/.test(mpBlock));
check("schema 认 cache_read", /\bcache_read\s*:/.test(mpBlock));

console.log("\n=== 6. 反向自检：schema 缺键时必须报出来 ===");
// 模拟「只认 cache」的旧 schema
const fakeOldSchema = `model_pricing: z.record(z.string(), z.object({
    billingMode: z.enum(["volume","request"]).optional(),
    input: z.number().optional(),
    output: z.number().optional(),
    cache: z.number().optional(),
})).optional()`;
check("旧 schema 会被 cache_write 断言捕获", !/\bcache_write\s*:/.test(fakeOldSchema));
check("旧 schema 会被 cache_read 断言捕获", !/\bcache_read\s*:/.test(fakeOldSchema));

console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
if (fail > 0) process.exitCode = 1;