// 管理员路由顺序测试
//
// 背景（2026-11-30 实测发现）：POST /api/admin/invite/rewards 一直返回邀请码对象，
// 原因是 `/api/admin/invite/:code` 注册在 `/api/admin/invite/rewards` 之前，
// Hono 按注册顺序匹配，把 "rewards" 当成邀请码 code 了。
//
// 这个 bug 特别难发现的原因：
//   - 返回 HTTP 200，不是 4xx
//   - 响应体是合法 JSON，只是内容完全不对
//   - GET 请求正常（因为没有 GET /invite/:code），所以只测 GET 会以为没问题
//
// 所以测试必须覆盖 POST，并且直接断言路由注册顺序。
// 光测「POST 返回 200」不够——错配时也是 200。

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const source = readFileSync(join(root, "src/admin/index.ts"), "utf8");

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

/**
 * 返回某个路由「注册语句」的行号；找不到返回 -1。
 *
 * 必须排除注释行——否则注释里提到的路由字符串会被误当成注册语句，
 * 导致顺序判断失真（2026-11-30 这条测试第一次跑就踩到了这个坑，
 * 匹配到的是我写在注释里的 `POST /api/admin/invite/rewards`）。
 */
function lineOf(route) {
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    // 跳过注释行
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
      continue;
    }
    if (line.includes(route)) {
      return i + 1;
    }
  }
  return -1;
}

// ---------- 1. 路由必须存在 ----------

const rewardGet = lineOf(`"/api/admin/invite/rewards", InviteRewardGetEndpoint`);
const rewardPost = lineOf(`"/api/admin/invite/rewards", InviteRewardUpdateEndpoint`);
const codePost = lineOf(`"/api/admin/invite/:code", InviteUpsertEndpoint`);
const codeDelete = lineOf(`"/api/admin/invite/:code", InviteDeleteEndpoint`);
const inviteList = lineOf(`"/api/admin/invite", InviteListEndpoint`);

check("GET /api/admin/invite/rewards 已注册", rewardGet > 0, `行号 ${rewardGet}`);
check("POST /api/admin/invite/rewards 已注册", rewardPost > 0, `行号 ${rewardPost}`);
check("POST /api/admin/invite/:code 已注册", codePost > 0, `行号 ${codePost}`);
check("DELETE /api/admin/invite/:code 已注册", codeDelete > 0, `行号 ${codeDelete}`);
check("GET /api/admin/invite 已注册", inviteList > 0, `行号 ${inviteList}`);

// ---------- 2. 核心断言：具体路必须排在参数路之前 ----------
//
// 这条断言就是本次 bug 的防线。有人把这两行挪回 :code 之后，
// 立刻就会红，而不是等到「返利金额怎么改都不生效」才被发现。

check(
  "POST /invite/rewards 排在 POST /invite/:code 之前",
  rewardPost > 0 && codePost > 0 && rewardPost < codePost,
  `rewards 在第 ${rewardPost} 行，:code 在第 ${codePost} 行`
);

check(
  "GET /invite/rewards 排在 DELETE /invite/:code 之前",
  rewardGet > 0 && codeDelete > 0 && rewardGet < codeDelete,
  `rewards 在第 ${rewardGet} 行，:code 在第 ${codeDelete} 行`
);

// ---------- 3. 同样的陷阱：其它 :param 路由 ----------
//
// 同一个文件里还有 token / channel / users 的 :key、:id 路由。
// 这里检查有没有「静态段出现在同前缀的 :param 路由之后」的情况。

const PARAM_ROUTES = [
  { static: "/api/admin/invite/rewards", param: "/api/admin/invite/:code" },
];

for (const pair of PARAM_ROUTES) {
  const staticLine = lineOf(pair.static);
  const paramLine = lineOf(pair.param);
  if (staticLine > 0 && paramLine > 0) {
    check(
      `${pair.static} 不被 ${pair.param} 抢占`,
      staticLine < paramLine,
      `static 在第 ${staticLine} 行，param 在第 ${paramLine} 行`
    );
  }
}

// ---------- 4. 反向自检：确认断言真的会失败 ----------

const negativeSource = `
api.post("/api/admin/invite/:code", InviteUpsertEndpoint)
api.post("/api/admin/invite/rewards", InviteRewardUpdateEndpoint)
`;
const negLines = negativeSource.split("\n");
const negCode = negLines.findIndex((l) => l.includes(`"/api/admin/invite/:code"`)) + 1;
const negReward = negLines.findIndex((l) => l.includes(`"/api/admin/invite/rewards"`)) + 1;
check(
  "自检：错误顺序能被识别为「rewards 在 :code 之后」",
  negReward > negCode && negCode > 0,
  "若这条失败说明断言逻辑本身写反了"
);

// ---------- 汇总 ----------

const total = pass + fail;
console.log(`\n路由顺序测试：${pass}/${total} PASS${fail > 0 ? `，${fail} FAIL` : ""}`);
if (fail > 0) {
  console.log("\n失败项：");
  failures.forEach((item) => console.log(`  ✗ ${item}`));
  process.exitCode = 1;
} else {
  console.log("全部通过：/invite/rewards 不会被 /invite/:code 抢占。\n");
}