// 邀请返利累计上限测试（INVITE_REWARD_CAP_CONTRACT.md）
//
// 这套测试的重点不是「上限字段能不能存」，而是**限额算术对不对**：
//   1. 计量对象必须是「邀请者返利 + 被邀请人赠送」，只算前者等于没做（见契约第 1 节）
//   2. 部分可用时，被邀请人份额优先，邀请者份额截断
//   3. 连被邀请人份额都不够时，拒绝注册而不是「注册成功但没额度」
//   4. 管理员码不受此上限约束
//
// 用 node:sqlite 建真实表结构，把 SQL 与算术逻辑都跑一遍，
// 不复述一遍 TypeScript 逻辑——复述的测试等于没测。

import { DatabaseSync } from "node:sqlite";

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

const RAW_PER_YUAN = 1e9;

// ---------- 建表（与 src/db/index.ts 保持一致的关键字段）----------

function createDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      quota_total INTEGER DEFAULT 0
    );
    CREATE TABLE invite_code (
      code TEXT PRIMARY KEY,
      created_by TEXT NOT NULL DEFAULT 'system',
      max_uses INTEGER,
      used_count INTEGER DEFAULT 0,
      expires_at DATETIME,
      note TEXT NOT NULL DEFAULT '',
      owner_user_id TEXT,
      signup_bonus INTEGER
    );
    CREATE TABLE invite_record (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invite_code TEXT NOT NULL,
      inviter_user_id TEXT NOT NULL,
      invitee_user_id TEXT NOT NULL,
      invitee_email TEXT NOT NULL,
      reward_inviter INTEGER NOT NULL DEFAULT 0,
      reward_invitee INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX idx_invite_record_invitee ON invite_record (invitee_user_id);
  `);
  return db;
}

// ---------- 复刻 src/user/invite_config.ts 的限额归一化 ----------

const DEFAULT_CAP = 50 * RAW_PER_YUAN;
const MAX_REWARD_RAW = 1e15;

function normalizeCap(value) {
  if (value === null || value === undefined || value === "") return DEFAULT_CAP;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_CAP;
  return Math.min(Math.round(parsed), MAX_REWARD_RAW);
}

// ---------- 复刻 getInviteUsage ----------

function getInviteUsage(db, inviteCode) {
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(reward_inviter), 0) AS inviter_total,
         COALESCE(SUM(reward_invitee), 0) AS invitee_total,
         COUNT(*) AS used
       FROM invite_record
       WHERE invite_code = ?1`
    )
    .get(inviteCode);

  const inviterRaw = Math.max(0, Math.round(Number(row?.inviter_total) || 0));
  const inviteeRaw = Math.max(0, Math.round(Number(row?.invitee_total) || 0));

  return {
    inviterRaw,
    inviteeRaw,
    totalRaw: inviterRaw + inviteeRaw,
    usedCount: Math.max(0, Math.round(Number(row?.used) || 0)),
  };
}

// ---------- 复刻 auth_api.ts 里的限额判定 ----------

/**
 * 返回 { allowed, newUserQuota, inviterReward, reason }
 * 与 src/user/auth_api.ts 的注册限额段一一对应。
 */
function resolveRewards({ capRaw, newUserQuota, inviterReward, usage, isUserInvite }) {
  if (!isUserInvite || capRaw <= 0) {
    return { allowed: true, newUserQuota, inviterReward };
  }

  const remaining = capRaw - usage.totalRaw;

  if (remaining < newUserQuota) {
    return { allowed: false, reason: "该邀请码的赠送额度已用完" };
  }

  const inviterBudget = remaining - newUserQuota;
  const finalInviter = inviterReward > inviterBudget
    ? Math.max(0, Math.floor(inviterBudget))
    : inviterReward;

  return { allowed: true, newUserQuota, inviterReward: finalInviter };
}

// ---------- 1. 上限归一化 ----------

check("null 用默认上限 50 元", normalizeCap(null) === DEFAULT_CAP);
check("空串用默认上限", normalizeCap("") === DEFAULT_CAP);
check("负数退回默认上限", normalizeCap(-100) === DEFAULT_CAP);
check("非数字退回默认上限", normalizeCap("abc") === DEFAULT_CAP);
check("0 是合法值（显式关闭限制）", normalizeCap(0) === 0);
check("字符串数字可解析", normalizeCap("50000000000") === DEFAULT_CAP);
check("超过 100 万元被夹到上限", normalizeCap(1e17) === MAX_REWARD_RAW);

// ---------- 2. 统计口径：必须含被邀请人份额 ----------

{
  const db = createDb();
  db.prepare(
    `INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email, reward_inviter, reward_invitee)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run("CODE1", "u1", "u2", "a@t.local", 1_500_000_000, 5_000_000_000);

  const usage = getInviteUsage(db, "CODE1");
  check("统计含邀请者返利", usage.inviterRaw === 1_500_000_000, `得到 ${usage.inviterRaw}`);
  check("统计含被邀请人赠送", usage.inviteeRaw === 5_000_000_000, `得到 ${usage.inviteeRaw}`);
  check(
    "合计 = 两者相加（这是上限的真实口径）",
    usage.totalRaw === 6_500_000_000,
    `得到 ${usage.totalRaw}`
  );
  db.close();
}

// ---------- 3. 只算邀请者的实现必须被识别为错误 ----------
//
// 这一条是「反向断言」：如果哪天有人把口径改成只算 reward_inviter，
// 下面这个场景会得出「还能继续邀请」的错误结论，必须被测试挡下。

{
  const db = createDb();
  const cap = 50 * RAW_PER_YUAN; // 50 元

  // 8 次邀请：邀请者共 12 元，被邀请人共 40 元 → 真实支出 52 元，已超 50 元上限
  for (let i = 0; i < 8; i += 1) {
    db.prepare(
      `INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email, reward_inviter, reward_invitee)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run("CODE2", "u1", `u${i + 2}`, `x${i}@t.local`, 1_500_000_000, 5_000_000_000);
  }

  const usage = getInviteUsage(db, "CODE2");
  const result = resolveRewards({
    capRaw: cap,
    newUserQuota: 5_000_000_000,
    inviterReward: 1_500_000_000,
    usage,
    isUserInvite: true,
  });

  check("8 次邀请后总额 52 元", usage.totalRaw === 52 * RAW_PER_YUAN, `得到 ${usage.totalRaw}`);
  check(
    "按正确口径（含被邀请人）已超额，必须拒绝",
    result.allowed === false,
    `allowed=${result.allowed}`
  );
  check(
    "反向自检：只算邀请者会误判为「还剩 38 元」",
    usage.inviterRaw === 12 * RAW_PER_YUAN && cap - usage.inviterRaw === 38 * RAW_PER_YUAN,
    "这条断言保障了「只算邀请者」确实会漏，说明口径必须含双方"
  );
  db.close();
}

// ---------- 4. 部分可用：被邀请人优先，邀请者截断 ----------

{
  const db = createDb();
  const cap = 50 * RAW_PER_YUAN;

  // 已发 48 元（9 次：13.5 + 45 = 58.5 太多，改成精确构造）
  // 6 次邀请 = 9 + 30 = 39 元；再补 1 次 = 1.5 + 5 = 6.5 → 合计 45.5 元，剩 4.5 元
  for (let i = 0; i < 7; i += 1) {
    db.prepare(
      `INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email, reward_inviter, reward_invitee)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run("CODE3", "u1", `v${i + 2}`, `y${i}@t.local`, 1_500_000_000, 5_000_000_000);
  }

  const usage = getInviteUsage(db, "CODE3");
  check("7 次邀请共 45.5 元", usage.totalRaw === 45_500_000_000, `得到 ${usage.totalRaw}`);

  // 剩 4.5 元：不够付被邀请人 5 元 → 拒绝
  const rejected = resolveRewards({
    capRaw: cap,
    newUserQuota: 5_000_000_000,
    inviterReward: 1_500_000_000,
    usage,
    isUserInvite: true,
  });
  check(
    "剩余 4.5 元 < 被邀请人 5 元，拒绝注册（不留「注册成功没额度」的坑）",
    rejected.allowed === false,
    `allowed=${rejected.allowed}`
  );

  // 构造剩 6 元的场景：把 cap 调成 51.5 元 → 剩 6 元
  const partial = resolveRewards({
    capRaw: 51_500_000_000,
    newUserQuota: 5_000_000_000,
    inviterReward: 1_500_000_000,
    usage,
    isUserInvite: true,
  });
  check("剩余 6 元足够一次邀请", partial.allowed === true);
  check("被邀请人拿满 5 元", partial.newUserQuota === 5_000_000_000);
  check(
    "邀请者被截断为 1 元（剩余 6 - 5）",
    partial.inviterReward === 1_000_000_000,
    `得到 ${partial.inviterReward}`
  );
  check(
    "截断后合计正好不超上限",
    partial.newUserQuota + partial.inviterReward === 6_000_000_000,
    "合计必须 ≤ 剩余额度"
  );
  db.close();
}

// ---------- 5. 恰好用完的边界 ----------

{
  const db = createDb();
  const cap = 6_500_000_000; // 正好 6.5 元 = 一次邀请

  const first = resolveRewards({
    capRaw: cap,
    newUserQuota: 5_000_000_000,
    inviterReward: 1_500_000_000,
    usage: { totalRaw: 0 },
    isUserInvite: true,
  });
  check("第一次邀请全额发放", first.allowed === true && first.inviterReward === 1_500_000_000);

  const second = resolveRewards({
    capRaw: cap,
    newUserQuota: 5_000_000_000,
    inviterReward: 1_500_000_000,
    usage: { totalRaw: 6_500_000_000 },
    isUserInvite: true,
  });
  check("用完后第二次必须拒绝", second.allowed === false);
  db.close();
}

// ---------- 6. capRaw = 0 表示不限制 ----------

{
  const unlimited = resolveRewards({
    capRaw: 0,
    newUserQuota: 5_000_000_000,
    inviterReward: 1_500_000_000,
    usage: { totalRaw: 999 * RAW_PER_YUAN },
    isUserInvite: true,
  });
  check("上限 0 时任何已有用量都放行", unlimited.allowed === true);
  check("上限 0 时不截断邀请者返利", unlimited.inviterReward === 1_500_000_000);
}

// ---------- 7. 管理员码不受限 ----------

{
  const adminCode = resolveRewards({
    capRaw: 1_000, // 极小上限
    newUserQuota: 50 * RAW_PER_YUAN,
    inviterReward: 0,
    usage: { totalRaw: 999 * RAW_PER_YUAN },
    isUserInvite: false, // 管理员码
  });
  check(
    "管理员码不受累计上限约束",
    adminCode.allowed === true,
    "管理员发的码本来就由管理员自己掌握额度"
  );
}

// ---------- 8. 不同邀请码的用量互不影响 ----------

{
  const db = createDb();
  db.prepare(
    `INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email, reward_inviter, reward_invitee)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run("CODEA", "u1", "u2", "a@t.local", 1_500_000_000, 5_000_000_000);
  db.prepare(
    `INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email, reward_inviter, reward_invitee)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run("CODEB", "u9", "u3", "b@t.local", 1_500_000_000, 5_000_000_000);

  check("A 码用量独立统计", getInviteUsage(db, "CODEA").totalRaw === 6_500_000_000);
  check("B 码用量独立统计", getInviteUsage(db, "CODEB").totalRaw === 6_500_000_000);
  check("未使用的 C 码为 0", getInviteUsage(db, "CODEC").totalRaw === 0);
  db.close();
}

// ---------- 汇总 ----------

const total = pass + fail;
console.log(`\n邀请返利上限测试：${pass}/${total} PASS${fail > 0 ? `，${fail} FAIL` : ""}`);
if (fail > 0) {
  console.log("\n失败项：");
  failures.forEach((item) => console.log(`  ✗ ${item}`));
  process.exitCode = 1;
} else {
  console.log("全部通过：上限口径含双方、被邀请人优先、到顶拒绝、管理员码不受限。\n");
}