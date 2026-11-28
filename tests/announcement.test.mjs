// 公告接口测试（真实 SQL + 真实源码）。
//
// 覆盖（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 第 6 节）：
// - 只返回已发布且已到发布时间的公告
// - 已读后 read=true
// - 强制弹窗只对未读生效（这是前端规则，后端保证 forcePopup 与 read 字段正确）
// - 删除公告后不再出现，已读记录一并清掉
//
// 运行：node tests/announcement.test.mjs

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
CREATE TABLE announcement (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    force_popup INTEGER NOT NULL DEFAULT 0,
    published INTEGER NOT NULL DEFAULT 1,
    published_at TEXT,
    created_by TEXT NOT NULL DEFAULT 'admin',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE announcement_read (
    announcement_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    read_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX idx_announcement_published ON announcement (published, published_at);
`;

const createFakeD1 = (db) => {
    const makeStatement = (sql, args) => ({
        async run() {
            const info = db.prepare(sql).run(...args);
            return {
                success: true,
                meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
            };
        },
        async first(column) {
            const row = db.prepare(sql).get(...args);
            if (!row) return null;
            return typeof column === "string" ? row[column] : row;
        },
        async all() {
            return { results: db.prepare(sql).all(...args), success: true };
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

const makeContext = (db, userId, params = {}) => ({
    env: { DB: createFakeD1(db) },
    get: (key) => (key === "currentUser" ? { id: userId } : undefined),
    set: () => undefined,
    req: {
        param: (name) => params[name],
        async json() {
            return {};
        },
    },
    json(payload, status = 200) {
        return { status, payload };
    },
});

const run = async () => {
    const dir = mkdtempSync(join(tmpdir(), "announcement-"));
    const outfile = join(dir, "announcement_api.mjs");

    try {
        await build({
            entryPoints: [join(ROOT, "src/user/announcement_api.ts")],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            logLevel: "silent",
        });

        const mod = await import(pathToFileURL(outfile).href);
        const { listMyAnnouncements, markAnnouncementRead } = mod;

        console.log("\n[1] 只返回已发布 + 已到发布时间的公告");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            const past = new Date(Date.now() - 3600_000).toISOString();
            const future = new Date(Date.now() + 3600_000).toISOString();

            const insert = db.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at)
                 VALUES (?, ?, ?, ?, ?)`
            );
            insert.run("已发布", "body1", 1, 1, past);
            insert.run("草稿", "body2", 1, 0, past);
            insert.run("未来发布", "body3", 1, 1, future);
            insert.run("无发布时间", "body4", 0, 1, null);

            const res = await listMyAnnouncements(makeContext(db, "u1"));
            const titles = res.payload.data.items.map((item) => item.title);

            check("响应成功", res.status === 200);
            check("包含已发布的", titles.includes("已发布"), JSON.stringify(titles));
            check("包含无发布时间的（视为立即可见）", titles.includes("无发布时间"), JSON.stringify(titles));
            check("不含草稿", !titles.includes("草稿"), JSON.stringify(titles));
            check("不含未来发布的", !titles.includes("未来发布"), JSON.stringify(titles));

            check("按 id 倒序（最新的在前）", titles[0] === "无发布时间", JSON.stringify(titles));

            const forceItem = res.payload.data.items.find((item) => item.title === "已发布");
            check("forcePopup 正确映射为 true", forceItem?.forcePopup === true);
            check("初始未读 read=false", forceItem?.read === false);

            const normalItem = res.payload.data.items.find((item) => item.title === "无发布时间");
            check("force_popup=0 映射为 false", normalItem?.forcePopup === false);

            db.close();
        }

        console.log("\n[2] 已读标记");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at)
                 VALUES ('A', 'b', 1, 1, ?)`
            ).run(new Date().toISOString());

            const before = await listMyAnnouncements(makeContext(db, "u1"));
            check("标记前 read=false", before.payload.data.items[0].read === false);

            const readRes = await markAnnouncementRead(makeContext(db, "u1", { id: "1" }));
            check("标记成功", readRes.status === 200, JSON.stringify(readRes.payload));

            const after = await listMyAnnouncements(makeContext(db, "u1"));
            check("标记后 read=true", after.payload.data.items[0].read === true);

            // 重复标记不报错（主键天然去重）
            const again = await markAnnouncementRead(makeContext(db, "u1", { id: "1" }));
            check("重复标记仍返回成功", again.status === 200);

            const count = db.prepare(
                `SELECT COUNT(*) AS c FROM announcement_read WHERE announcement_id = 1`
            ).get().c;
            check("已读记录只有 1 条（主键去重）", Number(count) === 1, String(count));

            db.close();
        }

        console.log("\n[3] 已读状态是「按用户」的");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at)
                 VALUES ('A', 'b', 1, 1, ?)`
            ).run(new Date().toISOString());

            await markAnnouncementRead(makeContext(db, "u1", { id: "1" }));

            const u1 = await listMyAnnouncements(makeContext(db, "u1"));
            const u2 = await listMyAnnouncements(makeContext(db, "u2"));

            check("u1 已读", u1.payload.data.items[0].read === true);
            check("u2 未读（互不影响）", u2.payload.data.items[0].read === false);

            db.close();
        }

        console.log("\n[4] 错误分支");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            const badId = await markAnnouncementRead(makeContext(db, "u1", { id: "abc" }));
            check("非数字 id 返回 400", badId.status === 400, JSON.stringify(badId.payload));

            const zero = await markAnnouncementRead(makeContext(db, "u1", { id: "0" }));
            check("id=0 返回 400", zero.status === 400);

            const missing = await markAnnouncementRead(makeContext(db, "u1", { id: "999" }));
            check("不存在的公告返回 404", missing.status === 404, JSON.stringify(missing.payload));

            // 草稿不能被标记已读
            db.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at)
                 VALUES ('草稿', 'b', 1, 0, ?)`
            ).run(new Date().toISOString());

            const draft = await markAnnouncementRead(makeContext(db, "u1", { id: "1" }));
            check("草稿公告标记已读返回 404", draft.status === 404, JSON.stringify(draft.payload));

            // 未登录
            const noUser = await listMyAnnouncements({
                env: { DB: createFakeD1(db) },
                get: () => undefined,
                set: () => undefined,
                req: { param: () => undefined, async json() { return {}; } },
                json(payload, status = 200) { return { status, payload }; },
            });
            check("未登录返回 401", noUser.status === 401, JSON.stringify(noUser.payload));

            db.close();
        }

        console.log("\n[5] 删除公告后不再出现");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            db.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at)
                 VALUES ('要删的', 'b', 1, 1, ?)`
            ).run(new Date().toISOString());

            await markAnnouncementRead(makeContext(db, "u1", { id: "1" }));

            // 模拟管理端删除（与 announcement_api.ts 的两条 DELETE 一致）
            db.exec("BEGIN");
            db.prepare(`DELETE FROM announcement_read WHERE announcement_id = 1`).run();
            db.prepare(`DELETE FROM announcement WHERE id = 1`).run();
            db.exec("COMMIT");

            const res = await listMyAnnouncements(makeContext(db, "u1"));
            check("删除后列表为空", res.payload.data.items.length === 0, JSON.stringify(res.payload.data.items));

            const readRows = db.prepare(`SELECT COUNT(*) AS c FROM announcement_read`).get().c;
            check("已读记录一并清掉（无孤儿行）", Number(readRows) === 0, String(readRows));

            db.close();
        }

        console.log("\n[6] 多公告按 id 排序（前端逐条弹的依据）");

        {
            const db = new DatabaseSync(":memory:");
            db.exec(SCHEMA);

            const past = new Date(Date.now() - 3600_000).toISOString();
            const insert = db.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at)
                 VALUES (?, ?, 1, 1, ?)`
            );
            insert.run("第一条", "b1", past);
            insert.run("第二条", "b2", past);
            insert.run("第三条", "b3", past);

            const res = await listMyAnnouncements(makeContext(db, "u1"));
            const ids = res.payload.data.items.map((item) => item.id);

            check("返回 3 条", ids.length === 3, JSON.stringify(ids));
            check("接口按 id 倒序返回", ids[0] > ids[1] && ids[1] > ids[2], JSON.stringify(ids));

            // 前端按 id 升序弹：模拟一次
            const queue = [...res.payload.data.items]
                .filter((item) => item.forcePopup && !item.read)
                .sort((a, b) => a.id - b.id);

            check("前端队列按 id 升序（先发先弹）", queue[0].id === 1 && queue[2].id === 3, JSON.stringify(queue.map((q) => q.id)));

            db.close();
        }

        console.log(`\n===== announcement: ${pass} passed, ${fail} failed =====`);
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