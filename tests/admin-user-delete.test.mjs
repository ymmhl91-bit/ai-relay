// 管理端删除用户接口测试
//
// 这个接口能删数据，所以测试重点不是「能不能删」，而是**能不能被误删**：
//   1. 不传 / 传错 confirmEmail → 必须拒绝（点错一行不该删掉账号）
//   2. 管理员账号 → 必须拒绝（删掉最后一个 admin 就永久锁死后台）
//   3. 关联数据必须一起清（孤儿 api_token 会让已删用户的 Key 继续能用）
//
// 用 esbuild 打包真实源码 + node:sqlite 跑真实 SQL，不复述逻辑。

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
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE user_session (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL DEFAULT '',
    expires_at TEXT
);
CREATE TABLE api_token (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    api_key TEXT UNIQUE,
    name TEXT,
    owner_user_id TEXT,
    usage INTEGER DEFAULT 0
);
CREATE TABLE invite_code (
    code TEXT PRIMARY KEY,
    owner_user_id TEXT,
    max_uses INTEGER DEFAULT 1,
    used_count INTEGER DEFAULT 0
);
CREATE TABLE invite_record (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invite_code TEXT NOT NULL,
    inviter_user_id TEXT NOT NULL,
    invitee_user_id TEXT NOT NULL,
    invitee_email TEXT NOT NULL,
    reward_inviter INTEGER DEFAULT 0,
    reward_invitee INTEGER DEFAULT 0
);
`;

const createFakeD1 = (db) => {
    const makeStatement = (sql, args) => ({
        async run() {
            const stmt = db.prepare(sql);
            const info = stmt.run(...args);
            return { success: true, meta: { changes: Number(info.changes) } };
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

const makeContext = (db, id, body) => ({
    env: { DB: createFakeD1(db) },
    get: () => undefined,
    set: () => undefined,
    req: {
        param: (name) => (name === "id" ? id : undefined),
        async json() {
            return body;
        },
    },
    json(payload, status = 200) {
        return { status, payload };
    },
    text(body, status = 200) {
        return { status, body };
    },
});

const run = async () => {
    const dir = mkdtempSync(join(tmpdir(), "user-delete-"));
    const outfile = join(dir, "user_admin.mjs");

    try {
        await build({
            entryPoints: [join(ROOT, "src/admin/user_admin_api.ts")],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            logLevel: "silent",
            banner: {
                js: "import { webcrypto } from 'node:crypto'; if (!globalThis.crypto) globalThis.crypto = webcrypto;",
            },
        });

        const mod = await import(pathToFileURL(outfile).href);
        const { AdminUserDeleteEndpoint } = mod;
        const endpoint = new AdminUserDeleteEndpoint();

        const seed = (db) => {
            db.prepare(
                `INSERT INTO users (id, email, role, quota_total) VALUES (?, ?, ?, ?)`
            ).run("admin1", "admin@site.local", "admin", -1);
            db.prepare(
                `INSERT INTO users (id, email, role, quota_total) VALUES (?, ?, ?, ?)`
            ).run("u1", "victim@test.local", "user", 5000000000);
            db.prepare(
                `INSERT INTO user_session (id, user_id, token_hash) VALUES (?, ?, ?)`
            ).run("s1", "u1", "hash1");
            db.prepare(
                `INSERT INTO api_token (api_key, name, owner_user_id) VALUES (?, ?, ?)`
            ).run("sk-test-1", "k1", "u1");
            db.prepare(
                `INSERT INTO api_token (api_key, name, owner_user_id) VALUES (?, ?, ?)`
            ).run("sk-test-2", "k2", "u1");
            db.prepare(
                `INSERT INTO invite_code (code, owner_user_id) VALUES (?, ?)`
            ).run("CODE1", "u1");
            db.prepare(
                `INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email)
                 VALUES (?, ?, ?, ?)`
            ).run("CODE1", "u1", "u9", "x@test.local");
        };

        console.log("[1] 必须回传 confirmEmail");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            seed(db);

            const res = await endpoint.handle(makeContext(db, "u1", {}));
            check("不传 confirmEmail 被拒", res.status === 400, JSON.stringify(res.payload));

            const stillThere = db.prepare(`SELECT id FROM users WHERE id = 'u1'`).get();
            check("用户仍然存在", Boolean(stillThere?.id));

            db.close();
        }

        console.log("[2] confirmEmail 不匹配被拒");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            seed(db);

            const res = await endpoint.handle(makeContext(db, "u1", { confirmEmail: "someone@else.local" }));
            check("邮箱不匹配被拒", res.status === 400, JSON.stringify(res.payload));

            const stillThere = db.prepare(`SELECT id FROM users WHERE id = 'u1'`).get();
            check("用户未被删除", Boolean(stillThere?.id));

            db.close();
        }

        console.log("[3] 不能删除管理员账号");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            seed(db);

            const res = await endpoint.handle(
                makeContext(db, "admin1", { confirmEmail: "admin@site.local" })
            );
            check("管理员账号被拒", res.status === 400, JSON.stringify(res.payload));

            const stillThere = db.prepare(`SELECT id FROM users WHERE id = 'admin1'`).get();
            check("管理员未被删除", Boolean(stillThere?.id));

            db.close();
        }

        console.log("[4] 正确删除：主记录与关联数据一起清");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            seed(db);

            // 大小写不一致也应通过（邮箱不区分大小写）
            const res = await endpoint.handle(
                makeContext(db, "u1", { confirmEmail: "VICTIM@TEST.LOCAL" })
            );
            check("删除成功", res.status === 200, JSON.stringify(res.payload));
            check("返回删除了 2 个 Key", res.payload?.data?.deletedTokens === 2, JSON.stringify(res.payload));

            check("用户已删除", !db.prepare(`SELECT id FROM users WHERE id = 'u1'`).get());
            check("会话已清理", !db.prepare(`SELECT id FROM user_session WHERE user_id = 'u1'`).get());
            check(
                "Key 已清理（否则已删用户的 Key 还能用，这是安全漏洞）",
                !db.prepare(`SELECT id FROM api_token WHERE owner_user_id = 'u1'`).get()
            );
            check("邀请码已清理", !db.prepare(`SELECT code FROM invite_code WHERE owner_user_id = 'u1'`).get());
            check(
                "邀请记录已清理",
                !db.prepare(`SELECT id FROM invite_record WHERE inviter_user_id = 'u1'`).get()
            );

            check(
                "管理员不受影响",
                Boolean(db.prepare(`SELECT id FROM users WHERE id = 'admin1'`).get()?.id)
            );

            db.close();
        }

        console.log("[5] 用户不存在返回 404");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);
            seed(db);

            const res = await endpoint.handle(
                makeContext(db, "nope", { confirmEmail: "nope@test.local" })
            );
            check("不存在的用户返回 404", res.status === 404, JSON.stringify(res.payload));

            db.close();
        }

        console.log(`\n===== admin-user-delete: ${pass} passed, ${fail} failed =====`);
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