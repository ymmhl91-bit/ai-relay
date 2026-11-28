import { Context } from "hono";

/**
 * 用户侧仪表盘（见 USER_FRONTEND_V2_CONTRACT.md 3.1）
 *
 * 三个维度：总览 / 按 Key / 按模型，全部来自 request_log。
 *
 * 红线：
 * 1. 归属过滤写在 SQL 里（WHERE user_id = ?），不查全表再内存过滤。
 * 2. 按 Key 聚合走 LEFT JOIN，输出只能是打码后的 key，完整 key 永不出现在响应里。
 * 3. cached_tokens 上游未提供时是 NULL，SUM 自动忽略 NULL——这与「不补 0」一致，
 *    不能写成 COALESCE(cached_tokens, 0) 那样把「没数据」伪装成「命中 0」。
 */

// 打码规则与 token_api 的 maskApiKey 保持一致：前 8 + ... + 后 4，长度 < 16 一律 ***
const maskApiKey = (key: unknown): string => {
    if (typeof key !== "string" || key.length < 16) {
        return "***";
    }

    return `${key.slice(0, 8)}...${key.slice(-4)}`;
};

// 数值归一：所有聚合值都可能是 NULL（表为空时），统一归到 0，但百分比单独处理
const toSafeInt = (value: unknown): number => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return 0;
    }
    return Math.max(0, Math.round(parsed));
};

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401 | 403 | 404 | 500
) => {
    return c.json({ success: false, message }, status);
};

type TotalsRow = {
    request_count: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    cached_tokens: number | null;
    total_tokens: number | null;
    cost_raw: number | null;
};

type ByKeyRow = {
    api_key: string | null;
    token_id: number | null;
    token_value: string | null;
    request_count: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    cached_tokens: number | null;
    cost_raw: number | null;
};

type ByModelRow = {
    model: string | null;
    request_count: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    cached_tokens: number | null;
    cost_raw: number | null;
};

// api_token.value 里存着 channel_keys，解析时只取 name 一个字段，
// 绝不把整个对象带进响应（这是红线 2 的落地方式）
const extractTokenName = (raw: string | null): string | null => {
    if (!raw) {
        return null;
    }

    try {
        const parsed = JSON.parse(raw) as { name?: unknown };
        return typeof parsed?.name === "string" && parsed.name.trim()
            ? parsed.name.trim()
            : null;
    } catch {
        return null;
    }
};

// GET /api/user/dashboard
export const myDashboard = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    const userId = currentUser.id;

    // 三个查询并行：D1 的往返是主要成本，串行会白等两次
    const [totalsResult, byKeyResult, byModelResult] = await Promise.all([
        c.env.DB.prepare(
            `SELECT
                COUNT(*) AS request_count,
                SUM(prompt_tokens) AS prompt_tokens,
                SUM(completion_tokens) AS completion_tokens,
                SUM(cached_tokens) AS cached_tokens,
                SUM(total_tokens) AS total_tokens,
                SUM(cost_raw) AS cost_raw
             FROM request_log
             WHERE user_id = ?`
        ).bind(userId).first<TotalsRow>(),

        c.env.DB.prepare(
            `SELECT
                l.api_key AS api_key,
                t.rowid AS token_id,
                t.value AS token_value,
                COUNT(*) AS request_count,
                SUM(l.prompt_tokens) AS prompt_tokens,
                SUM(l.completion_tokens) AS completion_tokens,
                SUM(l.cached_tokens) AS cached_tokens,
                SUM(l.cost_raw) AS cost_raw
             FROM request_log l
             LEFT JOIN api_token t
                ON t.key = l.api_key AND t.owner_user_id = ?
             WHERE l.user_id = ?
             GROUP BY l.api_key
             ORDER BY cost_raw DESC`
        ).bind(userId, userId).all<ByKeyRow>(),

        c.env.DB.prepare(
            `SELECT
                COALESCE(model, '未知') AS model,
                COUNT(*) AS request_count,
                SUM(prompt_tokens) AS prompt_tokens,
                SUM(completion_tokens) AS completion_tokens,
                SUM(cached_tokens) AS cached_tokens,
                SUM(cost_raw) AS cost_raw
             FROM request_log
             WHERE user_id = ?
             GROUP BY COALESCE(model, '未知')
             ORDER BY cost_raw DESC`
        ).bind(userId).all<ByModelRow>(),
    ]);

    const promptTokens = toSafeInt(totalsResult?.prompt_tokens);
    const cachedTokens = toSafeInt(totalsResult?.cached_tokens);

    // 命中率：prompt 为 0 时没有分母，必须给 null，前端显示「—」
    // 写成 0 会让用户以为「一个都没命中」，那是伪造数据
    const cacheHitRate = promptTokens > 0 ? cachedTokens / promptTokens : null;

    const byKey = (byKeyResult.results || []).map((row) => ({
        tokenId: row.token_id === null || row.token_id === undefined
            ? null
            : Number(row.token_id),
        name: extractTokenName(row.token_value) || "已删除的 Key",
        maskedKey: maskApiKey(row.api_key),
        requestCount: toSafeInt(row.request_count),
        promptTokens: toSafeInt(row.prompt_tokens),
        completionTokens: toSafeInt(row.completion_tokens),
        cachedTokens: toSafeInt(row.cached_tokens),
        costRaw: toSafeInt(row.cost_raw),
    }));

    const byModel = (byModelResult.results || []).map((row) => ({
        model: row.model || "未知",
        requestCount: toSafeInt(row.request_count),
        promptTokens: toSafeInt(row.prompt_tokens),
        completionTokens: toSafeInt(row.completion_tokens),
        cachedTokens: toSafeInt(row.cached_tokens),
        costRaw: toSafeInt(row.cost_raw),
    }));

    return c.json({
        success: true,
        data: {
            totals: {
                requestCount: toSafeInt(totalsResult?.request_count),
                promptTokens,
                completionTokens: toSafeInt(totalsResult?.completion_tokens),
                cachedTokens,
                totalTokens: toSafeInt(totalsResult?.total_tokens),
                costRaw: toSafeInt(totalsResult?.cost_raw),
                cacheHitRate,
            },
            byKey,
            byModel,
        },
    });
};