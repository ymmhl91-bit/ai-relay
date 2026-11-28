// Key 级限制（过期 / 模型白名单 / 滚动窗口限额）的端到端测试。
//
// 原则：跑的是真实源码，不是复述的判断逻辑。
// 做法：用 esbuild 把 src/providers/shared/token-limits.ts 打包成 ESM，
//       再用一个最小的 DB 假实现喂给它，验证真实分支行为。
//
// 运行：node tests/key-limits.test.mjs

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

// 最小 Context 假实现：只提供 token-limits 用到的 c.env.DB
const makeContext = (windowUsage) => {
    const calls = [];
    return {
        calls,
        env: {
            DB: {
                prepare(sql) {
                    return {
                        bind(...args) {
                            return {
                                async first() {
                                    calls.push({ sql, args });
                                    return windowUsage;
                                },
                            };
                        },
                    };
                },
            },
        },
    };
};

const HOUR = 60 * 60 * 1000;

const run = async () => {
    const dir = mkdtempSync(join(tmpdir(), "key-limits-"));
    const outfile = join(dir, "token-limits.mjs");

    try {
        await build({
            entryPoints: [join(ROOT, "src/providers/shared/token-limits.ts")],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            logLevel: "silent",
        });

        const mod = await import(pathToFileURL(outfile).href);
        const {
            checkTokenExpiry,
            checkModelWhitelist,
            hasAnyWindowLimit,
            checkWindowLimits,
            checkCheapLimits,
        } = mod;

        console.log("\n[1] 过期检查");

        // 没配过期时间 = 永不过期
        check(
            "缺省 expires_at 视为永不过期",
            checkTokenExpiry({ name: "k", channel_keys: [], total_quota: 0 }).ok === true,
        );

        check(
            "expires_at 为 null 视为永不过期",
            checkTokenExpiry({ name: "k", channel_keys: [], total_quota: 0, expires_at: null }).ok === true,
        );

        // 已过期：必须 401
        const past = new Date(Date.now() - HOUR).toISOString();
        const expired = checkTokenExpiry({
            name: "k", channel_keys: [], total_quota: 0, expires_at: past,
        });
        check("已过期返回 ok:false", expired.ok === false);
        check("已过期状态码是 401", expired.status === 401, JSON.stringify(expired));
        check(
            "已过期消息含 expired",
            typeof expired.message === "string" && expired.message.includes("expired"),
            expired.message,
        );

        // 未来时间：必须放行
        const future = new Date(Date.now() + HOUR).toISOString();
        check(
            "未来到期时间放行",
            checkTokenExpiry({ name: "k", channel_keys: [], total_quota: 0, expires_at: future }).ok === true,
        );

        // 恰好等于当前时刻：边界按「已过期」处理（<=）
        const nowIso = new Date(1700000000000).toISOString();
        check(
            "边界：到期时刻等于 now 也算过期",
            checkTokenExpiry(
                { name: "k", channel_keys: [], total_quota: 0, expires_at: nowIso },
                1700000000000,
            ).ok === false,
        );

        // 非法日期：宁可拦住，也不放行
        const invalid = checkTokenExpiry({
            name: "k", channel_keys: [], total_quota: 0, expires_at: "not-a-date",
        });
        check("非法 expires_at 不放行", invalid.ok === false);
        check("非法 expires_at 状态码是 401", invalid.status === 401);

        console.log("\n[2] 模型白名单");

        const noWhitelist = { name: "k", channel_keys: [], total_quota: 0 };
        check(
            "缺省 model_whitelist 不限制",
            checkModelWhitelist(noWhitelist, "gpt-6.2-sol").ok === true,
        );
        check(
            "空数组 model_whitelist 不限制",
            checkModelWhitelist({ ...noWhitelist, model_whitelist: [] }, "任意模型").ok === true,
        );
        check(
            "白名单命中放行",
            checkModelWhitelist({ ...noWhitelist, model_whitelist: ["gpt-6.2-sol"] }, "gpt-6.2-sol").ok === true,
        );

        const denied = checkModelWhitelist(
            { ...noWhitelist, model_whitelist: ["gpt-6.2-sol"] },
            "gpt-6.2-astra",
        );
        check("白名单未命中拦截", denied.ok === false);
        check("白名单未命中状态码是 403", denied.status === 403, JSON.stringify(denied));
        check(
            "白名单消息带请求的模型名",
            typeof denied.message === "string" && denied.message.includes("gpt-6.2-astra"),
            denied.message,
        );

        // 大小写敏感（与运行时 findChannelModelMapping 一致）
        check(
            "白名单大小写敏感：GPT-6.2-SOL 不放行 gpt-6.2-sol 规则",
            checkModelWhitelist(
                { ...noWhitelist, model_whitelist: ["gpt-6.2-sol"] },
                "GPT-6.2-SOL",
            ).ok === false,
        );

        console.log("\n[3] 窗口限额：是否需要查库");

        check("没有任何 limit 时不查库", hasAnyWindowLimit(noWhitelist) === false);
        check("limit 为 0 视为未配置", hasAnyWindowLimit({ ...noWhitelist, limit_5h: 0 }) === false);
        check("limit 为负数视为未配置", hasAnyWindowLimit({ ...noWhitelist, limit_1d: -1 }) === false);
        check("配了 limit_5h 就要查库", hasAnyWindowLimit({ ...noWhitelist, limit_5h: 1 }) === true);
        check("配了 limit_7d 就要查库", hasAnyWindowLimit({ ...noWhitelist, limit_7d: 1 }) === true);

        // 未配限额时绝不能碰 DB
        {
            const c = makeContext({ h5: 0, d1: 0, d7: 0 });
            const result = await checkWindowLimits(c, "sk-test", noWhitelist);
            check("未配限额：直接放行", result.ok === true);
            check("未配限额：零次数据库查询", c.calls.length === 0, `查了 ${c.calls.length} 次`);
        }

        console.log("\n[4] 窗口限额：超限判定");

        // 5 小时已用 6 元，限额 5 元 → 拦截
        {
            const c = makeContext({ h5: 6e9, d1: 6e9, d7: 6e9 });
            const result = await checkWindowLimits(
                c,
                "sk-test",
                { ...noWhitelist, limit_5h: 5e9 },
            );
            check("5h 超限拦截", result.ok === false);
            check("5h 超限状态码是 429", result.status === 429, JSON.stringify(result));
            check(
                "5h 超限消息带 5h",
                typeof result.message === "string" && result.message.includes("5h"),
                result.message,
            );
            check("5h 超限只查一次库", c.calls.length === 1, `查了 ${c.calls.length} 次`);
        }

        // 恰好等于限额 → 拦截（>= 判定），不能等到下一次才拦
        {
            const c = makeContext({ h5: 5e9, d1: 0, d7: 0 });
            const result = await checkWindowLimits(c, "sk-test", { ...noWhitelist, limit_5h: 5e9 });
            check("恰好等于限额即拦截", result.ok === false);
        }

        // 未到限额 → 放行
        {
            const c = makeContext({ h5: 4.99e9, d1: 0, d7: 0 });
            const result = await checkWindowLimits(c, "sk-test", { ...noWhitelist, limit_5h: 5e9 });
            check("未到限额放行", result.ok === true, JSON.stringify(result));
        }

        // 多窗口：5h 没过但 1d 超了 → 拦截，且消息报 1d
        {
            const c = makeContext({ h5: 1e9, d1: 20e9, d7: 20e9 });
            const result = await checkWindowLimits(
                c,
                "sk-test",
                { ...noWhitelist, limit_5h: 5e9, limit_1d: 10e9 },
            );
            check("多窗口：1d 超限拦截", result.ok === false);
            check(
                "多窗口：消息报 1d",
                typeof result.message === "string" && result.message.includes("1d"),
                result.message,
            );
        }

        // 短窗口先报：5h 与 1d 同时超限，报 5h
        {
            const c = makeContext({ h5: 99e9, d1: 99e9, d7: 99e9 });
            const result = await checkWindowLimits(
                c,
                "sk-test",
                { ...noWhitelist, limit_5h: 1e9, limit_1d: 1e9 },
            );
            check(
                "同时超限时先报短窗口 5h",
                typeof result.message === "string" && result.message.includes("5h"),
                result.message,
            );
        }

        // 数据库返回 NULL（表为空）→ 归零，不拦截
        {
            const c = makeContext({ h5: null, d1: null, d7: null });
            const result = await checkWindowLimits(c, "sk-test", { ...noWhitelist, limit_5h: 1e9 });
            check("聚合为 NULL 时按 0 处理，放行", result.ok === true, JSON.stringify(result));
        }

        console.log("\n[5] checkCheapLimits 组合");

        // 过期优先于白名单
        {
            const result = checkCheapLimits(
                {
                    name: "k", channel_keys: [], total_quota: 0,
                    expires_at: new Date(Date.now() - HOUR).toISOString(),
                    model_whitelist: ["other-model"],
                },
                "gpt-6.2-sol",
            );
            check("过期优先于白名单被报出", result.ok === false && result.status === 401);
        }

        // 未过期但白名单不中
        {
            const result = checkCheapLimits(
                {
                    name: "k", channel_keys: [], total_quota: 0,
                    expires_at: new Date(Date.now() + HOUR).toISOString(),
                    model_whitelist: ["other-model"],
                },
                "gpt-6.2-sol",
            );
            check("未过期时白名单生效", result.ok === false && result.status === 403);
        }

        console.log(`\n===== key-limits: ${pass} passed, ${fail} failed =====`);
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