import { Context } from "hono";

/**
 * Key 级限制校验（见 USER_FRONTEND_V2_CONTRACT.md 第 2 节）
 *
 * 三个检查，全部在请求打到上游之前完成，顺序按「便宜 → 昂贵」：
 *   1. 过期检查        —— 纯内存，代价为零
 *   2. 模型白名单      —— 纯内存，代价为零
 *   3. 滚动窗口限额    —— 需要查库，仅在 Key 真的配了限额时才查
 *
 * 设计取舍：
 * - 所有新字段都是可选的，缺失即「不限制」，保证老 Key 行为完全不变。
 * - 限额统计依赖 request_log 的 cost_raw。日志保留期默认 90 天，7 日窗口不受影响。
 *   若管理员把保留期设到小于 7 天，7 日窗口会少算——这是可接受的降级，
 *   不为了一个边界情况引入额外的计数器表。
 */

export type LimitWindow = "5h" | "1d" | "7d";

export type TokenLimitCheckResult =
    | { ok: true }
    | { ok: false; status: 401 | 403 | 429; message: string };

// 窗口上限的粗略保护：防止手滑输入天文数字导致 SQL 溢出
const MAX_LIMIT_RAW = 1e15;

// 读取布尔式「是否配置了某个限额」；<= 0 与缺失等价，都表示不限
const hasLimit = (value: unknown): boolean => {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
};

// 过期检查：纯内存，最先执行
export const checkTokenExpiry = (
    tokenData: ApiTokenData,
    nowMs: number = Date.now()
): TokenLimitCheckResult => {
    const raw = tokenData?.expires_at;
    if (!raw) {
        return { ok: true };
    }

    const expiresAtMs = Date.parse(raw);
    // 无法解析的过期时间按「已过期」处理：宁可拦住，也不放行一个含义不明的 Key
    if (!Number.isFinite(expiresAtMs)) {
        return { ok: false, status: 401, message: "API key has an invalid expiry date" };
    }

    if (expiresAtMs <= nowMs) {
        return { ok: false, status: 401, message: "API key has expired" };
    }

    return { ok: true };
};

// 模型白名单：缺失或空数组 = 不限制
export const checkModelWhitelist = (
    tokenData: ApiTokenData,
    requestedModel: string
): TokenLimitCheckResult => {
    const whitelist = tokenData?.model_whitelist;

    if (!Array.isArray(whitelist) || whitelist.length === 0) {
        return { ok: true };
    }

    if (whitelist.includes(requestedModel)) {
        return { ok: true };
    }

    return {
        ok: false,
        status: 403,
        message: `Model not allowed for this key: ${requestedModel}`,
    };
};

// Key 是否配了任意一个窗口限额；调用方据此决定要不要查库
export const hasAnyWindowLimit = (tokenData: ApiTokenData): boolean => {
    return hasLimit(tokenData?.limit_5h)
        || hasLimit(tokenData?.limit_1d)
        || hasLimit(tokenData?.limit_7d);
};

type WindowUsageRow = {
    h5: number | null;
    d1: number | null;
    d7: number | null;
};

// 一次查询同时取三个窗口的花费，避免三次往返
const fetchWindowUsage = async (
    c: Context<HonoCustomType>,
    apiKey: string
): Promise<{ h5: number; d1: number; d7: number }> => {
    const row = await c.env.DB.prepare(
        `SELECT
            COALESCE(SUM(CASE WHEN created_at >= datetime('now','-5 hours') THEN cost_raw ELSE 0 END), 0) AS h5,
            COALESCE(SUM(CASE WHEN created_at >= datetime('now','-1 day')   THEN cost_raw ELSE 0 END), 0) AS d1,
            COALESCE(SUM(CASE WHEN created_at >= datetime('now','-7 days')  THEN cost_raw ELSE 0 END), 0) AS d7
         FROM request_log
         WHERE api_key = ?`
    ).bind(apiKey).first<WindowUsageRow>();

    return {
        h5: Math.max(0, Number(row?.h5) || 0),
        d1: Math.max(0, Number(row?.d1) || 0),
        d7: Math.max(0, Number(row?.d7) || 0),
    };
};

/**
 * 滚动窗口限额检查。
 *
 * 任选一个窗口超限即拦截。检查顺序从短到长：
 * 短窗口先拦，用户看到的提示更贴近真实原因（刚刚刷爆的是 5 小时，不是 7 天）。
 */
export const checkWindowLimits = async (
    c: Context<HonoCustomType>,
    apiKey: string,
    tokenData: ApiTokenData
): Promise<TokenLimitCheckResult> => {
    if (!hasAnyWindowLimit(tokenData)) {
        return { ok: true };
    }

    const usage = await fetchWindowUsage(c, apiKey);

    const windows: Array<{ window: LimitWindow; limit: unknown; used: number }> = [
        { window: "5h", limit: tokenData.limit_5h, used: usage.h5 },
        { window: "1d", limit: tokenData.limit_1d, used: usage.d1 },
        { window: "7d", limit: tokenData.limit_7d, used: usage.d7 },
    ];

    for (const item of windows) {
        if (!hasLimit(item.limit)) {
            continue;
        }

        const limit = Math.min(MAX_LIMIT_RAW, Number(item.limit));
        if (item.used >= limit) {
            return {
                ok: false,
                status: 429,
                message: `Rate limit exceeded: ${item.window} limit reached`,
            };
        }
    }

    return { ok: true };
};

// 组合校验：过期 + 白名单（都不查库），供 resolveChannel 在拿到 model 后一次调用
export const checkCheapLimits = (
    tokenData: ApiTokenData,
    requestedModel: string
): TokenLimitCheckResult => {
    const expiry = checkTokenExpiry(tokenData);
    if (!expiry.ok) {
        return expiry;
    }

    return checkModelWhitelist(tokenData, requestedModel);
};
