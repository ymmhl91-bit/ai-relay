// 注册赠额与邀请返利测试。
//
// 原则：跑真实源码 + 真实 SQL，不是复述判断。
// 做法：node:sqlite 建同构库 → 包成 D1 形状 → esbuild 打包真实 registerEndpoint 后调用。
//
// 覆盖（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 第 6 节）：
// - 管理员码 signup_bonus = 3 元 → 新用户 3 元，邀请者不变
// - 管理员码 signup_bonus = NULL → 新用户 0 元
// - 用户码 → 新用户拿全局配置，邀请者拿全局配置
// - 邀请者被停用 → 邀请者 0，新用户照常
// - 自邀请 → 拒绝
// - 唯一约束：同一用户第二个邀请码必须失败
// - 名额用尽：两人抢最后一个名额只有一人成功
//
// 运行：node tests/register-invite-reward.test.mjs

import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = new URL("..", import.meta.url).pathname;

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

const YUAN = 1_000_000_000;

const SCHEMA = `
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL DEFAULT 'active',
    quota_total INTEGER NOT NULL DEFAULT 0,
    invite_code TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE TABLE invite_code (
    code TEXT PRIMARY KEY,
    created_by TEXT NOT NULL DEFAULT 'system',
    max_uses INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    owner_user_id TEXT,
    signup_bonus INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX idx_invite_code_owner
    ON invite_code (owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE invite_record (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invite_code TEXT NOT NULL,
    inviter_user_id TEXT NOT NULL,
    invitee_user_id TEXT NOT NULL,
    invitee_email TEXT NOT NULL,
    reward_inviter INTEGER NOT NULL DEFAULT 0,
    reward_invitee INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX idx_invite_record_invitee ON invite_record (invitee_user_id);
CREATE INDEX idx_invite_record_inviter ON invite_record (inviter_user_id, created_at);
`;

// node:sqlite 包成 D1 形状；batch 用事务保证与 D1 一致
const createFakeD1 = (db) => {
    const makeStatement = (sql, args) => ({
        async run() {
            const stmt = db.prepare(sql);
            const info = stmt.run(...args);
            return {
                success: true,
                meta: {
                    changes: Number(info.changes),
                    last_row_id: Number(info.lastInsertRowid),
                },
            };
        },
        async first(column) {
            const stmt = db.prepare(sql);
            const row = stmt.get(...args);
            if (!row) return null;
            return typeof column === "string" ? row[column] : row;
        },
        async all() {
            const stmt = db.prepare(sql);
            return { results: stmt.all(...args), success: true };
        },
    });

    return {
        prepare(sql) {
            return {
                bind(...args) {
                    return makeStatement(sql, args);
                },
                ...makeStatement(sql, []),
            };
        },
        async batch(statements) {
            db.exec("BEGIN");
            try {
                const results = [];
                for (const statement of statements) {
                    results.push(await statement.run());
                }
                db.exec("COMMIT");
                return results;
            } catch (error) {
                db.exec("ROLLBACK");
                throw error;
            }
        },
    };
};

const makeContext = (db) => {
    const fakeD1 = createFakeD1(db);
    return (body) => ({
        env: { DB: fakeD1 },
        get: () => undefined,
        set: () => undefined,
        req: {
            async json() {
                return body;
            },
        },
        json(payload, status = 200) {
            return { status, payload };
        },
        header: () => null,
    });
};

const run = async () => {
    const dir = mkdtempSync(join(tmpdir(), "invite-reward-"));
    const outfile = join(dir, "auth_api.mjs");

    try {
        await build({
            entryPoints: [join(ROOT, "src/user/auth_api.ts")],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            logLevel: "silent",
            // crypto.getRandomValues 在 node 里需要显式注入 WebCrypto
            banner: {
                js: "import { webcrypto } from 'node:crypto'; if (!globalThis.crypto) globalThis.crypto = webcrypto;",
            },
        });

        const mod = await import(pathToFileURL(outfile).href);
        const { registerEndpoint, DEFAULT_NEW_USER_QUOTA } = mod;

        const callRegister = async (db, body) => {
            const c = makeContext(db)(body);
            return registerEndpoint(c);
        };

        const seedUser = (db, id, email, quota, status = "active") => {
            db.prepare(
                `INSERT INTO users (id, email, display_name, quota_total, status)
                 VALUES (?, ?, 'u', ?, ?)`
            ).run(id, email, quota, status);
        };

        const seedCode = (db, code, opts) => {
            db.prepare(
                `INSERT INTO invite_code (code, max_uses, used_count, expires_at, owner_user_id, signup_bonus)
                 VALUES (?, ?, ?, ?, ?, ?)`
            ).run(
                code,
                opts.maxUses ?? 10,
                opts.usedCount ?? 0,
                opts.expiresAt ?? null,
                opts.owner ?? null,
                opts.signupBonus ?? null,
            );
        };

        const getQuota = (db, id) => db.prepare(
            `SELECT quota_total FROM users WHERE id = ?`
        ).get(id)?.quota_total;

        console.log("\n[1] DEFAULT_NEW_USER_QUOTA 已改为 0");

        check("DEFAULT_NEW_USER_QUOTA === 0", DEFAULT_NEW_USER_QUOTA === 0, String(DEFAULT_NEW_USER_QUOTA));

        console.log("\n[2] 管理员码：signup_bonus 决定新用户额度");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedCode(db, "ADMIN3", { maxUses: 5, signupBonus: 3 * YUAN });

            const res = await callRegister(db, {
                email: "a@test.local", password: "Password123", inviteCode: "ADMIN3",
            });

            check("注册成功", res.status === 200, JSON.stringify(res.payload));
            check("返回额度 = 3 元", res.payload?.data?.quotaTotal === 3 * YUAN, String(res.payload?.data?.quotaTotal));

            const userId = res.payload?.data?.id;
            check("库里的额度 = 3 元", getQuota(db, userId) === 3 * YUAN, String(getQuota(db, userId)));

            // 管理员码不产生邀请记录
            const records = db.prepare(`SELECT COUNT(*) AS c FROM invite_record`).get().c;
            check("管理员码不写邀请记录", Number(records) === 0, String(records));

            const usedCount = db.prepare(
                `SELECT used_count FROM invite_code WHERE code = 'ADMIN3'`
            ).get().used_count;
            check("邀请码计数 +1", Number(usedCount) === 1, String(usedCount));

            db.close();
        }

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            // 管理员码，signup_bonus 为 NULL → 新用户 0 元
            seedCode(db, "ADMINNULL", { maxUses: 5, signupBonus: null });

            const res = await callRegister(db, {
                email: "b@test.local", password: "Password123", inviteCode: "ADMINNULL",
            });

            check("signup_bonus=NULL 注册成功", res.status === 200, JSON.stringify(res.payload));
            check("新用户额度 = 0", res.payload?.data?.quotaTotal === 0, String(res.payload?.data?.quotaTotal));

            const userId = res.payload?.data?.id;
            check("库里额度 = 0", getQuota(db, userId) === 0, String(getQuota(db, userId)));

            db.close();
        }

        {
            // signup_bonus = 0 显式配置，也是 0
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            seedCode(db, "ADMINZERO", { maxUses: 5, signupBonus: 0 });

            const res = await callRegister(db, {
                email: "c@test.local", password: "Password123", inviteCode: "ADMINZERO",
            });

            check("signup_bonus=0 时额度为 0", res.payload?.data?.quotaTotal === 0);
            db.close();
        }

        console.log("\n[3] 用户码：双方都拿全局配置");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "inviter1", "inviter1@test.local", 0);
            seedCode(db, "USERC0DE", { maxUses: 5, owner: "inviter1" });

            // 全局：新用户 5 元，邀请者 1.5 元
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_new_user', ?)`).run(String(5 * YUAN));
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_inviter', ?)`).run(String(1.5 * YUAN));

            const res = await callRegister(db, {
                email: "newbie@test.local", password: "Password123", inviteCode: "USERC0DE",
            });

            check("用户码注册成功", res.status === 200, JSON.stringify(res.payload));
            check("新用户拿 5 元", res.payload?.data?.quotaTotal === 5 * YUAN, String(res.payload?.data?.quotaTotal));

            check(
                "邀请者到账 1.5 元",
                getQuota(db, "inviter1") === 1.5 * YUAN,
                String(getQuota(db, "inviter1")),
            );

            const record = db.prepare(
                `SELECT * FROM invite_record WHERE inviter_user_id = 'inviter1'`
            ).get();
            check("写了邀请记录", Boolean(record));
            check("记录里 invite_code 正确", record?.invite_code === "USERC0DE", record?.invite_code);
            check("记录里 reward_inviter = 1.5 元", Number(record?.reward_inviter) === 1.5 * YUAN, String(record?.reward_inviter));
            check("记录里 reward_invitee = 5 元", Number(record?.reward_invitee) === 5 * YUAN, String(record?.reward_invitee));

            db.close();
        }

        {
            // 全局配置改成自定义金额，验证不是写死的
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "inviter2", "inviter2@test.local", 10 * YUAN);
            seedCode(db, "CUSTOM0K", { maxUses: 5, owner: "inviter2" });

            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_new_user', ?)`).run(String(2 * YUAN));
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_inviter', ?)`).run(String(0.5 * YUAN));

            const res = await callRegister(db, {
                email: "newbie2@test.local", password: "Password123", inviteCode: "CUSTOM0K",
            });

            check("自定义金额：新用户 2 元", res.payload?.data?.quotaTotal === 2 * YUAN, String(res.payload?.data?.quotaTotal));
            check(
                "自定义金额：邀请者 10 + 0.5 = 10.5 元（累加而非覆盖）",
                getQuota(db, "inviter2") === 10.5 * YUAN,
                String(getQuota(db, "inviter2")),
            );

            db.close();
        }

        console.log("\n[4] 邀请者被停用 / 无限额度");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "banned", "banned@test.local", 0, "banned");
            seedCode(db, "BANNED0K", { maxUses: 5, owner: "banned" });
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_new_user', ?)`).run(String(5 * YUAN));
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_inviter', ?)`).run(String(1.5 * YUAN));

            const res = await callRegister(db, {
                email: "v@test.local", password: "Password123", inviteCode: "BANNED0K",
            });

            check("被停用邀请者的码仍可注册", res.status === 200, JSON.stringify(res.payload));
            check("新用户照常拿 5 元", res.payload?.data?.quotaTotal === 5 * YUAN);
            check("被停用的邀请者拿 0", getQuota(db, "banned") === 0, String(getQuota(db, "banned")));

            db.close();
        }

        {
            // 邀请者是无限额度（-1）：不该被加，保持 -1
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "unlimited", "unlimited@test.local", -1);
            seedCode(db, "UNLIM0K", { maxUses: 5, owner: "unlimited" });
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_inviter', ?)`).run(String(1.5 * YUAN));

            await callRegister(db, {
                email: "w@test.local", password: "Password123", inviteCode: "UNLIM0K",
            });

            check("无限额度邀请者保持 -1", getQuota(db, "unlimited") === -1, String(getQuota(db, "unlimited")));

            db.close();
        }

        console.log("\n[5] 自邀请与无效码");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "self", "self@test.local", 0);
            seedCode(db, "SELF0C0DE", { maxUses: 5, owner: "self" });

            const res = await callRegister(db, {
                email: "self@test.local", password: "Password123", inviteCode: "SELF0C0DE",
            });

            // 邮箱已存在优先报 409；换一个大小写变体验证自邀请判断
            check("同邮箱被拒", res.status === 409 || res.status === 400, JSON.stringify(res.payload));

            const res2 = await callRegister(db, {
                email: "SELF@test.local", password: "Password123", inviteCode: "SELF0C0DE",
            });
            check("大小写变体也被当作同邮箱", res2.status === 409 || res2.status === 400);

            db.close();
        }

        {
            // 自邀请真正生效的场景：邀请者已存在，但用另一个邮箱注册时能识别出「不是自己」
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "owner", "owner@test.local", 0);
            seedCode(db, "OWNER0K", { maxUses: 5, owner: "owner" });
            db.prepare(`INSERT INTO settings (key, value) VALUES ('invite_reward_new_user', ?)`).run(String(5 * YUAN));

            // 用 owner 的邮箱（大小写不同）注册
            const selfRes = await callRegister(db, {
                email: "OWNER@TEST.LOCAL", password: "Password123", inviteCode: "OWNER0K",
            });
            check("自邀请被拒（邮箱大小写归一后命中）", selfRes.status !== 200, JSON.stringify(selfRes.payload));
            check(
                "自邀请的提示是「不能使用自己的邀请码」或「已注册」",
                typeof selfRes.payload?.message === "string"
                    && (selfRes.payload.message.includes("自己的邀请码") || selfRes.payload.message.includes("已注册")),
                selfRes.payload?.message,
            );

            db.close();
        }

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            const missing = await callRegister(db, {
                email: "x@test.local", password: "Password123", inviteCode: "NOSUCHCODE",
            });
            check("不存在的邀请码被拒", missing.status === 400);
            check(
                "提示为邀请码无效",
                typeof missing.payload?.message === "string" && missing.payload.message.includes("无效"),
                missing.payload?.message,
            );

            db.close();
        }

        {
            // 邀请者账号已被删（owner_user_id 指向不存在的用户）
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedCode(db, "GHOST0K", { maxUses: 5, owner: "ghost-user-id" });

            const res = await callRegister(db, {
                email: "y@test.local", password: "Password123", inviteCode: "GHOST0K",
            });
            check("邀请者已不存在时邀请码失效", res.status === 400, JSON.stringify(res.payload));

            db.close();
        }

        console.log("\n[6] 名额用尽：并发抢最后一个");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedCode(db, "LAST0NE", { maxUses: 1, usedCount: 0, signupBonus: 1 * YUAN });

            const [r1, r2] = await Promise.all([
                callRegister(db, { email: "p1@test.local", password: "Password123", inviteCode: "LAST0NE" }),
                callRegister(db, { email: "p2@test.local", password: "Password123", inviteCode: "LAST0NE" }),
            ]);

            const okCount = [r1, r2].filter((r) => r.status === 200).length;
            check("两人抢 1 个名额，只有 1 人成功", okCount === 1, `成功 ${okCount} 个`);

            const usedCount = db.prepare(
                `SELECT used_count FROM invite_code WHERE code = 'LAST0NE'`
            ).get().used_count;
            check("used_count 只加 1", Number(usedCount) === 1, String(usedCount));

            const userCount = db.prepare(`SELECT COUNT(*) AS c FROM users`).get().c;
            check("只创建了 1 个用户", Number(userCount) === 1, String(userCount));

            db.close();
        }

        console.log("\n[7] 唯一约束：一人一个邀请码");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedUser(db, "one", "one@test.local", 0);

            db.prepare(
                `INSERT INTO invite_code (code, max_uses, owner_user_id) VALUES ('FIRST', 5, 'one')`
            ).run();

            let threw = false;
            try {
                db.prepare(
                    `INSERT INTO invite_code (code, max_uses, owner_user_id) VALUES ('SECOND', 5, 'one')`
                ).run();
            } catch {
                threw = true;
            }

            check("同一用户插入第二个邀请码被数据库拒绝", threw);

            // 管理员码（owner 为 NULL）可以同时存在多个，不受唯一索引影响
            let adminOk = true;
            try {
                db.prepare(`INSERT INTO invite_code (code, max_uses) VALUES ('ADM1', 5)`).run();
                db.prepare(`INSERT INTO invite_code (code, max_uses) VALUES ('ADM2', 5)`).run();
            } catch {
                adminOk = false;
            }
            check("管理员码（owner=NULL）不受唯一索引约束", adminOk);

            db.close();
        }

        console.log("\n[8] 已过期邀请码");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            seedCode(db, "EXPIRED", {
                maxUses: 5,
                expiresAt: new Date(Date.now() - 60_000).toISOString(),
                signupBonus: YUAN,
            });

            const res = await callRegister(db, {
                email: "z@test.local", password: "Password123", inviteCode: "EXPIRED",
            });
            check("过期邀请码被拒", res.status === 400, JSON.stringify(res.payload));

            db.close();
        }

        console.log("\n[9] 累计上限：达到上限后必须拒绝注册");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            // 被邀请人 5 元，邀请者 1.5 元，上限恰好 6.5 元 = 一次邀请
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_new_user", String(5 * YUAN));
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_inviter", String(1.5 * YUAN));
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_cap", String(6.5 * YUAN));

            seedUser(db, "inviter1", "boss@test.local", 0);
            seedCode(db, "CAPCODE", { maxUses: 50, owner: "inviter1" });

            const first = await callRegister(db, {
                email: "kid1@test.local", password: "Password123", inviteCode: "CAPCODE",
            });
            check("第一个小号注册成功", first.status === 200, JSON.stringify(first.payload));

            const kid1Quota = db.prepare("SELECT quota_total FROM users WHERE email = 'kid1@test.local'").get()?.quota_total;
            check("第一个小号拿到 5 元", kid1Quota === 5 * YUAN, String(kid1Quota));

            const inviterQuota1 = db.prepare("SELECT quota_total FROM users WHERE id = 'inviter1'").get()?.quota_total;
            check("邀请者拿到 1.5 元", inviterQuota1 === 1.5 * YUAN, String(inviterQuota1));

            const second = await callRegister(db, {
                email: "kid2@test.local", password: "Password123", inviteCode: "CAPCODE",
            });
            check("达到上限后第二个小号被拒", second.status === 400, JSON.stringify(second.payload));
            check(
                "拒绝理由是额度已用完",
                JSON.stringify(second.payload).includes("额度已用完"),
                JSON.stringify(second.payload)
            );

            const recCount = db.prepare("SELECT COUNT(*) AS n FROM invite_record WHERE invite_code = 'CAPCODE'").get().n;
            check("只有一条邀请记录（被拒的不入库）", recCount === 1, String(recCount));

            const kid2 = db.prepare("SELECT id FROM users WHERE email = 'kid2@test.local'").get();
            check("被拒的小号没有建出来", kid2 === undefined || kid2 === null, JSON.stringify(kid2));

            db.close();
        }

        console.log("\n[10] 上限不足时：被邀请人优先，邀请者被截断");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            // 上限 6 元：不够 5 + 1.5，但够 5 + 1
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_new_user", String(5 * YUAN));
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_inviter", String(1.5 * YUAN));
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_cap", String(6 * YUAN));

            seedUser(db, "inviter2", "boss2@test.local", 0);
            seedCode(db, "PARTCODE", { maxUses: 50, owner: "inviter2" });

            const res = await callRegister(db, {
                email: "kid3@test.local", password: "Password123", inviteCode: "PARTCODE",
            });
            check("注册成功（剩余够付被邀请人）", res.status === 200, JSON.stringify(res.payload));

            const inviteeQuota = db.prepare("SELECT quota_total FROM users WHERE email = 'kid3@test.local'").get()?.quota_total;
            const inviterQuota = db.prepare("SELECT quota_total FROM users WHERE id = 'inviter2'").get()?.quota_total;
            check("被邀请人拿满 5 元", inviteeQuota === 5 * YUAN, String(inviteeQuota));
            check("邀请者被截断为 1 元", inviterQuota === 1 * YUAN, String(inviterQuota));
            check("合计恰好等于上限 6 元", inviteeQuota + inviterQuota === 6 * YUAN, String(inviteeQuota + inviterQuota));

            // 记录里的金额必须与实发一致，否则后续统计会漂移
            const rec = db.prepare("SELECT reward_inviter, reward_invitee FROM invite_record WHERE invite_code = 'PARTCODE'").get();
            check("邀请记录里 reward_inviter 是截断后的 1 元", Number(rec?.reward_inviter) === 1 * YUAN, String(rec?.reward_inviter));
            check("邀请记录里 reward_invitee 是 5 元", Number(rec?.reward_invitee) === 5 * YUAN, String(rec?.reward_invitee));

            db.close();
        }

        console.log("\n[11] 管理员码不受累计上限约束");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            // 上限压到 1 元，管理员码送 50 元：如果被上限误伤，这里会失败
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_cap", String(1 * YUAN));
            seedCode(db, "ADMINCAP", { maxUses: 5, owner: null, signupBonus: 50 * YUAN });

            const res = await callRegister(db, {
                email: "admininvited@test.local", password: "Password123", inviteCode: "ADMINCAP",
            });
            check("管理员码在上限过小时仍能注册", res.status === 200, JSON.stringify(res.payload));

            const q = db.prepare("SELECT quota_total FROM users WHERE email = 'admininvited@test.local'").get()?.quota_total;
            check("管理员码赠送 50 元全额发放", q === 50 * YUAN, String(q));

            db.close();
        }

        console.log("\n[12] 上限设为 0 表示不限制");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_new_user", String(5 * YUAN));
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_inviter", String(1.5 * YUAN));
            db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("invite_reward_cap", "0");

            seedUser(db, "inviter3", "boss3@test.local", 0);
            seedCode(db, "NOLIMIT", { maxUses: 50, owner: "inviter3" });

            const res = await callRegister(db, {
                email: "kid4@test.local", password: "Password123", inviteCode: "NOLIMIT",
            });
            check("上限 0 时注册正常", res.status === 200, JSON.stringify(res.payload));

            const kid4Quota = db.prepare("SELECT quota_total FROM users WHERE email = 'kid4@test.local'").get()?.quota_total;
            const inviter3Quota = db.prepare("SELECT quota_total FROM users WHERE id = 'inviter3'").get()?.quota_total;
            check("上限 0 时被邀请人照常拿 5 元", kid4Quota === 5 * YUAN, String(kid4Quota));
            check("上限 0 时邀请者照常拿 1.5 元", inviter3Quota === 1.5 * YUAN, String(inviter3Quota));

            db.close();
        }

        console.log(`\n===== register-invite-reward: ${pass} passed, ${fail} failed =====`);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }

    if (fail > 0) {
        process.exit(1);
    }
};

run().catch((error) => {
    console.error("测试执行失败:", error);
    process.exit(1);
});