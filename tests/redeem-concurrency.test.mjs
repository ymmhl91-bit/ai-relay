// 兑换码接口的真数据库测试。
//
// 原则：跑真实源码 + 真实 SQL 语义，不是复述判断。
// 做法：
//   1. 用 node:sqlite 建一个与 D1 同构的最小库（redemption_code / users / api_token）
//   2. 给 redeem_api.ts 一个把 node:sqlite 包成 D1 形状的假 Context
//   3. 用 esbuild 打包真实源码后调用它，验证：
//      - 原子核销：同一个码两个请求抢，只有一个成功
//      - 额度三处同步：users 与所有 api_token 都 +amount
//      - 无限额度不消耗兑换码
//      - 过期 / 用完 / 不存在 的错误分支
//
// 运行：node tests/redeem-concurrency.test.mjs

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
CREATE TABLE api_token (
    key TEXT PRIMARY KEY,
    value TEXT,
    usage INTEGER DEFAULT 0,
    owner_user_id TEXT NOT NULL DEFAULT 'system',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE redemption_code (
    code TEXT PRIMARY KEY,
    amount INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT 'system',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`;

// 把 node:sqlite 包成 D1 的 prepare/bind/run/first/all + batch 形状。
// batch 用事务包起来，与 D1 的 batch 语义一致（原子执行）。
const createFakeD1 = (db) => {
    const makeStatement = (sql, args) => {
        return {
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
                if (!row) {
                    return null;
                }
                if (typeof column === "string") {
                    return row[column];
                }
                return row;
            },
            async all() {
                const stmt = db.prepare(sql);
                const rows = stmt.all(...args);
                return { results: rows, success: true };
            },
        };
    };

    return {
        prepare(sql) {
            return {
                bind(...args) {
                    return makeStatement(sql, args);
                },
                // 不带 bind 的调用（本测试里 batch 用不到，但保持形状一致）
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

const makeContext = (db, currentUser) => {
    const fakeD1 = createFakeD1(db);
    return {
        env: { DB: fakeD1 },
        get(key) {
            if (key === "currentUser") {
                return currentUser;
            }
            return undefined;
        },
        req: {
            async json() {
                return makeContext.body;
            },
        },
        json(payload, status = 200) {
            return { status, payload };
        },
    };
};

// 从 context 上读 body：每个用例单独设置
const callRedeem = async (fn, db, currentUser, body) => {
    const c = makeContext(db, currentUser);
    c.req = {
        async json() {
            return body;
        },
    };
    return fn(c);
};

const run = async () => {
    const dir = mkdtempSync(join(tmpdir(), "redeem-"));
    const outfile = join(dir, "redeem_api.mjs");

    try {
        await build({
            entryPoints: [join(ROOT, "src/user/redeem_api.ts")],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            logLevel: "silent",
            // hono 的 Context 只是类型，运行时不需要；bundle 时把导入当外部即可
            external: [],
        });

        const mod = await import(pathToFileURL(outfile).href);
        const { redeemCode } = mod;

        // ===== 用例 1：正常兑换，额度三处同步 =====
        console.log("\n[1] 正常兑换：额度三处同步");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare(
                `INSERT INTO users (id, email, quota_total) VALUES (?, ?, ?)`
            ).run("u1", "u1@test.local", 5_000_000_000);

            // 两把 Key：一把正常，一把无限额度
            db.prepare(
                `INSERT INTO api_token (key, value, owner_user_id) VALUES (?, ?, ?)`
            ).run("sk-normal", JSON.stringify({ name: "a", channel_keys: ["c"], total_quota: 5_000_000_000 }), "u1");
            db.prepare(
                `INSERT INTO api_token (key, value, owner_user_id) VALUES (?, ?, ?)`
            ).run("sk-unlimited", JSON.stringify({ name: "b", channel_keys: ["c"], total_quota: -1 }), "u1");
            // 别人的 Key：绝不能被改
            db.prepare(
                `INSERT INTO api_token (key, value, owner_user_id) VALUES (?, ?, ?)`
            ).run("sk-other", JSON.stringify({ name: "c", channel_keys: ["c"], total_quota: 1_000_000_000 }), "u2");

            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses) VALUES (?, ?, ?)`
            ).run("RD-TEST0001", 10_000_000_000, 1);

            const currentUser = { id: "u1", email: "u1@test.local", quota_total: 5_000_000_000 };
            const response = await callRedeem(redeemCode, db, currentUser, { code: "RD-TEST0001" });

            check("兑换成功 status 200", response.status === 200, JSON.stringify(response.payload));
            check("响应 success 为 true", response.payload?.success === true);
            check("返回充值金额 = 10 元", response.payload?.data?.amount === 10_000_000_000, String(response.payload?.data?.amount));
            check("返回新总额度 = 15 元", response.payload?.data?.quotaTotal === 15_000_000_000, String(response.payload?.data?.quotaTotal));
            check("不是「无限额度未消耗」分支", response.payload?.data?.notConsumed !== true);

            const userQuota = db.prepare(`SELECT quota_total FROM users WHERE id = 'u1'`).get().quota_total;
            check("users.quota_total 已加 10 元", userQuota === 15_000_000_000, String(userQuota));

            const normalToken = JSON.parse(
                db.prepare(`SELECT value FROM api_token WHERE key = 'sk-normal'`).get().value
            );
            check("普通 Key 的 total_quota 已加 10 元", normalToken.total_quota === 15_000_000_000, String(normalToken.total_quota));

            const unlimitedToken = JSON.parse(
                db.prepare(`SELECT value FROM api_token WHERE key = 'sk-unlimited'`).get().value
            );
            check("无限额度 Key 的 total_quota 保持 -1", unlimitedToken.total_quota === -1, String(unlimitedToken.total_quota));

            const otherToken = JSON.parse(
                db.prepare(`SELECT value FROM api_token WHERE key = 'sk-other'`).get().value
            );
            check("别人的 Key 完全没被动", otherToken.total_quota === 1_000_000_000, String(otherToken.total_quota));

            const usedCount = db.prepare(`SELECT used_count FROM redemption_code WHERE code = 'RD-TEST0001'`).get().used_count;
            check("兑换码 used_count 变为 1", usedCount === 1, String(usedCount));

            // 再用一次：已用完
            const second = await callRedeem(redeemCode, db, { ...currentUser, quota_total: 15_000_000_000 }, { code: "RD-TEST0001" });
            check("同一码第二次被拒", second.status === 400, JSON.stringify(second.payload));
            check(
                "被拒原因是已用完",
                typeof second.payload?.message === "string" && second.payload.message.includes("用完"),
                second.payload?.message,
            );

            db.close();
        }

        // ===== 用例 2：并发抢同一个码，只能成功一次 =====
        console.log("\n[2] 并发核销：同一个码抢 5 次只成功 1 次");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare(`INSERT INTO users (id, email, quota_total) VALUES (?, ?, ?)`).run("u1", "u1@test.local", 0);
            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses) VALUES (?, ?, ?)`
            ).run("RD-RACE", 1_000_000_000, 1);

            // 5 个请求同时打进来，验证「靠条件更新而非先查后写」。
            // 注意诚实边界：node:sqlite 是单线程同步库，这里测到的是
            // 「5 个逻辑请求交错执行时，只有 1 个能通过 used_count < max_uses 条件」，
            // 不是真正的数据库级并发。但这一条恰好就是 D1 上会发生的事——
            // D1 的 UPDATE 是原子的，条件不满足就是 changes=0，所以结论可以迁移。
            const currentUser = { id: "u1", email: "u1@test.local", quota_total: 0 };
            const attempts = await Promise.all(
                Array.from({ length: 5 }, () =>
                    callRedeem(redeemCode, db, currentUser, { code: "RD-RACE" })),
            );

            const okCount = attempts.filter((item) => item.status === 200).length;
            const failCount = attempts.filter((item) => item.status === 400).length;

            check("5 个并发请求只有 1 个成功", okCount === 1, `成功 ${okCount} 个`);
            check("其余 4 个都失败", failCount === 4, `失败 ${failCount} 个`);

            const usedCount = db.prepare(`SELECT used_count FROM redemption_code WHERE code = 'RD-RACE'`).get().used_count;
            check("兑换码只被核销 1 次", usedCount === 1, String(usedCount));

            const quota = db.prepare(`SELECT quota_total FROM users WHERE id = 'u1'`).get().quota_total;
            check("额度只增加 1 次（1 元）", quota === 1_000_000_000, String(quota));

            db.close();
        }

        // ===== 用例 3：无限额度账号不消耗兑换码 =====
        console.log("\n[3] 无限额度：不消耗兑换码");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare(`INSERT INTO users (id, email, quota_total) VALUES (?, ?, ?)`).run("u1", "u1@test.local", -1);
            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses) VALUES (?, ?, ?)`
            ).run("RD-INF", 5_000_000_000, 1);

            const response = await callRedeem(
                redeemCode,
                db,
                { id: "u1", email: "u1@test.local", quota_total: -1 },
                { code: "RD-INF" },
            );

            check("无限额度返回 200", response.status === 200);
            check("标记为未消耗", response.payload?.data?.notConsumed === true);
            check("quotaTotal 保持 -1", response.payload?.data?.quotaTotal === -1);

            const usedCount = db.prepare(`SELECT used_count FROM redemption_code WHERE code = 'RD-INF'`).get().used_count;
            check("兑换码 used_count 仍为 0（没白吃用户的码）", usedCount === 0, String(usedCount));

            db.close();
        }

        // ===== 用例 4：错误分支 =====
        console.log("\n[4] 错误分支");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            db.prepare(`INSERT INTO users (id, email, quota_total) VALUES (?, ?, ?)`).run("u1", "u1@test.local", 0);

            const currentUser = { id: "u1", email: "u1@test.local", quota_total: 0 };

            // 不存在
            const missing = await callRedeem(redeemCode, db, currentUser, { code: "RD-NOPE" });
            check("不存在的码被拒", missing.status === 400);
            check(
                "不存在的原因正确",
                typeof missing.payload?.message === "string" && missing.payload.message.includes("不存在"),
                missing.payload?.message,
            );

            // 空码
            const empty = await callRedeem(redeemCode, db, currentUser, { code: "   " });
            check("空码被拒", empty.status === 400);

            // 已过期
            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses, expires_at) VALUES (?, ?, ?, ?)`
            ).run("RD-OLD", 1_000_000_000, 1, new Date(Date.now() - 60_000).toISOString());

            const expired = await callRedeem(redeemCode, db, currentUser, { code: "RD-OLD" });
            check("过期的码被拒", expired.status === 400);
            check(
                "过期原因正确",
                typeof expired.payload?.message === "string" && expired.payload.message.includes("过期"),
                expired.payload?.message,
            );

            // 大小写敏感：小写查不到
            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses) VALUES (?, ?, ?)`
            ).run("RD-CASE", 1_000_000_000, 1);

            const lower = await callRedeem(redeemCode, db, currentUser, { code: "rd-case" });
            check("小写码查不到（大小写敏感）", lower.status === 400);

            const exact = await callRedeem(redeemCode, db, currentUser, { code: "RD-CASE" });
            check("完全一致的码可以兑换", exact.status === 200);

            // 前后空格自动去除
            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses) VALUES (?, ?, ?)`
            ).run("RD-TRIM", 1_000_000_000, 1);
            const trimmed = await callRedeem(redeemCode, db, currentUser, { code: "  RD-TRIM  " });
            check("前后空格被 trim 后成功", trimmed.status === 200);

            db.close();
        }

        // ===== 用例 5：金额异常被拦 =====
        console.log("\n[5] 异常金额");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            db.prepare(`INSERT INTO users (id, email, quota_total) VALUES (?, ?, ?)`).run("u1", "u1@test.local", 0);
            db.prepare(
                `INSERT INTO redemption_code (code, amount, max_uses) VALUES (?, ?, ?)`
            ).run("RD-ZERO", 0, 1);

            const zero = await callRedeem(
                redeemCode, db,
                { id: "u1", email: "u1@test.local", quota_total: 0 },
                { code: "RD-ZERO" },
            );
            check("金额为 0 的码被拒（不白给）", zero.status === 400);

            const usedCount = db.prepare(`SELECT used_count FROM redemption_code WHERE code = 'RD-ZERO'`).get().used_count;
            check("金额异常时兑换码未被核销", usedCount === 0, String(usedCount));

            db.close();
        }

        console.log(`\n===== redeem: ${pass} passed, ${fail} failed =====`);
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