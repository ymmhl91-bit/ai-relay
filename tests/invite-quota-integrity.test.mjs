// 邀请额度与配置边界：两处「页面说得比后端严」的地方
//
// 问题一（额度虚高）：
//   my_invite_api 用同一条 LIMIT 200 的明细查询既做列表又做求和，
//   注释却写「不受 LIMIT 200 影响」。邀请超过 200 人后 usedRaw 偏小，
//   页面显示的「剩余可发额度」比真实值大——用户会以为还能发。
//
// 问题二（码可静默失效）：
//   页面文案写「只能调大，不能调小到已用以下」，后端只校验 1..10000，
//   把 max_uses 改到 < used_count 时码立刻用尽，且不报错。
//
// 这两条都属「接口返回 200、页面不报错，但用户被误导」，只能靠断言代码结构抓。
// 运行：node tests/invite-quota-integrity.test.mjs

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const src = readFileSync(join(ROOT, "src/user/my_invite_api.ts"), "utf8");

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`); }
};

const sliceBetween = (s, startMarker, endMarker) => {
  const start = s.indexOf(startMarker);
  if (start < 0) return "";
  const end = s.indexOf(endMarker, start + startMarker.length);
  return end < 0 ? s.slice(start) : s.slice(start, end);
};

console.log("=== 1. 额度统计必须用全量 SUM，不能用被截断的明细 ===");
const getMyInvite = sliceBetween(src, "export const getMyInvite", "export const createMyInvite");
check("能找到 getMyInvite", getMyInvite.length > 0, `${getMyInvite.length} 字符`);

// 明细查询应带 LIMIT 200（只用于展示），求和必须另起一条 SUM 查询
check("明细查询仍带 LIMIT 200（列表展示用）", /LIMIT 200/.test(getMyInvite));
check("存在全量 SUM 查询", /SUM\(reward_inviter\)/.test(getMyInvite) && /SUM\(reward_invitee\)/.test(getMyInvite));
check("SUM 查询没有被 LIMIT 截断",
  !/SUM\(reward_inviter\)[\s\S]{0,300}?LIMIT/.test(getMyInvite));

// 求和必须来自 recordTotals，而不是 recordResult.results.reduce
check("求和取自 recordTotals", /recordTotals\?\.inviter_total/.test(getMyInvite));
check("求和不再遍历被截断的 recordResult.results",
  !/recordResult\.results \|\| \[\]\)\.reduce\(/.test(getMyInvite),
  getMyInvite.match(/recordResult\.results[^\n]{0,60}/g)?.join(" | ") || "");

console.log("\n=== 2. 改配置时必须校验 max_uses >= used_count ===");
const updateMyInvite = sliceBetween(src, "export const updateMyInvite", "// DELETE");
check("能找到 updateMyInvite", updateMyInvite.length > 0, `${updateMyInvite.length} 字符`);
check("查询里取出了 used_count", /SELECT code, used_count FROM invite_code/.test(updateMyInvite));
check("存在 max_uses < used_count 的拒绝分支",
  /parsed < usedCount/.test(updateMyInvite));
check("拒绝时返回 400", /parsed < usedCount[\s\S]{0,200}?400/.test(updateMyInvite));
check("错误信息带上已用次数", /不能小于已使用的/.test(updateMyInvite));

console.log("\n=== 3. 反向自检：旧写法必须被断言抓出 ===");
// 旧写法：用明细 reduce 求和
const fakeOldSum = `const inviteeTotalRaw = (recordResult.results || []).reduce(
    (sum, row) => sum + Math.max(0, Math.round(Number(row.reward_invitee) || 0)), 0
);`;
check("旧求和不含 SUM 查询 → 会被第 1 组断言抓出", !/SUM\(reward_invitee\)/.test(fakeOldSum));
check("旧求和遍历 recordResult.results → 会被抓出",
  /recordResult\.results \|\| \[\]\)\.reduce\(/.test(fakeOldSum));

// 旧写法：只校验区间，不比较 used_count
const fakeOldPatch = `if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_USES_LIMIT) {
    return fail(c, "可用次数需在 1 到 10000 之间", 400);
}`;
check("旧校验没有 parsed < usedCount → 会被第 2 组断言抓出",
  !/parsed < usedCount/.test(fakeOldPatch));

console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
if (fail > 0) process.exitCode = 1;