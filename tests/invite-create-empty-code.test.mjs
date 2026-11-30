// 「邀请码留空自动生成」全链路：从页面到路由到 handler
//
// 事故背景（2026-11-30，主人截图）：
//   管理端「新建邀请码」弹窗，邀请码输入框留空（页面写着「留空则自动生成」），
//   点创建 → 红框「请求的资源不存在」。
//
// 根因不是 handler 写错了，而是**请求根本到不了 handler**：
//   - 前端把空字符串拼进路径，请求 POST /api/admin/invite/（尾随斜杠）
//   - Hono 的 :code 不匹配空段 → 404
//   - handler 里那句 `rawCode.trim() ? ... : generateInviteCode()` 永远执行不到
//   - 「自动生成」的代码一直存在、一直被测试覆盖不到，因为没人测过「空 code 的路径」
//
// 这条测试用真实 Hono 路由做匹配验证，而不是 grep 源码——
// grep「代码里有 generateInviteCode」会让这个 bug 照样通过。
//
// 运行：node tests/invite-create-empty-code.test.mjs

import { Hono } from "hono";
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

console.log("=== 1. Hono 行为基线：:code 不匹配空段（这是事故根因）===");
{
  const app = new Hono();
  app.post("/api/admin/invite/:code", (c) => c.text("hit:" + c.req.param("code")));
  const withSlash = await app.request("/api/admin/invite/", { method: "POST" });
  const noSlash = await app.request("/api/admin/invite", { method: "POST" });
  const withCode = await app.request("/api/admin/invite/ABC", { method: "POST" });
  console.log(`  /invite/   -> ${withSlash.status}`);
  console.log(`  /invite    -> ${noSlash.status}`);
  console.log(`  /invite/ABC-> ${withCode.status}`);
  check("尾随斜杠（空段）会 404 —— 证实前端拼斜杠必然失败", withSlash.status === 404);
  check("不带参数同样 404 —— 证实必须单独注册无参路由", noSlash.status === 404);
  check("带真实 code 能匹配", withCode.status === 200);
}

console.log("\n=== 2. 修复后的路由表：无参创建必须能命中 ===");
{
  // 按 admin/index.ts 里的真实注册顺序重建（顺序本身也是被保护的对象）
  const app = new Hono();
  const hits = [];
  const mk = (label) => (c) => { hits.push(label); return c.text(label); };

  // 与 src/admin/index.ts 保持一致：rewards 在前，无参 upsert 其次，:code 最后
  app.get("/api/admin/invite", mk("list"));
  app.get("/api/admin/invite/rewards", mk("rewardGet"));
  app.post("/api/admin/invite/rewards", mk("rewardPost"));
  app.post("/api/admin/invite", mk("upsertNoCode"));
  app.post("/api/admin/invite/:code", mk("upsertWithCode"));
  app.delete("/api/admin/invite/:code", mk("delete"));

  const r1 = await app.request("/api/admin/invite", { method: "POST" });
  check("POST /api/admin/invite 命中「无参创建」", (await r1.text()) === "upsertNoCode");

  const r2 = await app.request("/api/admin/invite/ABC", { method: "POST" });
  check("POST /api/admin/invite/ABC 仍命中「带 code 创建」", (await r2.text()) === "upsertWithCode");

  const r3 = await app.request("/api/admin/invite/rewards", { method: "POST" });
  check("POST /api/admin/invite/rewards 仍命中返利配置（没被 :code 抢走）",
    (await r3.text()) === "rewardPost");

  const r4 = await app.request("/api/admin/invite", { method: "GET" });
  check("GET /api/admin/invite 仍是列表", (await r4.text()) === "list");
}

console.log("\n=== 3. 源码：路由与参数声明 ===");
const adminIndex = read("src/admin/index.ts");
const inviteApi = read("src/admin/invite_api.ts");

check("index.ts 注册了 POST /api/admin/invite（无参）",
  /api\.post\("\/api\/admin\/invite",\s*InviteUpsertEndpoint\)/.test(adminIndex));

// 顺序：无参 upsert 必须出现在 :code 之前
const posNoCode = adminIndex.indexOf('api.post("/api/admin/invite", InviteUpsertEndpoint)');
const posWithCode = adminIndex.indexOf('api.post("/api/admin/invite/:code", InviteUpsertEndpoint)');
check("无参路由注册在 :code 之前", posNoCode > 0 && posWithCode > 0 && posNoCode < posWithCode,
  `noCode=${posNoCode} withCode=${posWithCode}`);

const posRewards = adminIndex.indexOf('api.post("/api/admin/invite/rewards", InviteRewardUpdateEndpoint)');
check("rewards 路由仍排在 :code 之前", posRewards > 0 && posRewards < posWithCode,
  `rewards=${posRewards} withCode=${posWithCode}`);

check("schema 里 code 是 optional", /code:\s*z\.string\(\)\.optional\(\)/.test(inviteApi));

console.log("\n=== 4. 前端：空 code 不能拼出尾随斜杠 ===");
const client = read("frontend/src/api/client.ts");
check("upsertInviteCode 里有「留空走无参路径」的分支",
  /trimmed\s*\?\s*`\/api\/admin\/invite\/\$\{encodeURIComponent\(trimmed\)\}`\s*:\s*'\/api\/admin\/invite'/.test(client),
  client.match(/const path = [\s\S]{0,160}/)?.[0]?.replace(/\n\s*/g, " ") || "");
check("不再无条件拼 `/api/admin/invite/${...}`",
  !/request<ApiResponse<InviteCode>>\(\s*`\/api\/admin\/invite\/\$\{encodeURIComponent\(code\)\}`/.test(client));

console.log("\n=== 5. 反向自检：退回旧写法必须挂 ===");
const fakeOldClient = "request<ApiResponse<InviteCode>>(`/api/admin/invite/${encodeURIComponent(code)}`, { method: 'POST' });";
check("旧前端写法会被「不再无条件拼」抓到",
  /request<ApiResponse<InviteCode>>\(\s*`\/api\/admin\/invite\/\$\{encodeURIComponent\(code\)\}`/.test(fakeOldClient));

const fakeOldSchema = "params: z.object({ code: z.string().describe('Invite code') }),";
check("旧必填 schema 会被 optional 断言抓到",
  !/code:\s*z\.string\(\)\.optional\(\)/.test(fakeOldSchema));

console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
if (fail > 0) process.exitCode = 1;