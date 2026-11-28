import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";
import {
    MAX_LOG_RETENTION_DAYS,
    getLogRetentionDays,
    maybeCleanupRequestLogs,
    saveLogRetentionDays,
} from "./request_log";

/**
 * 管理员请求日志接口（契约第 3.4 ~ 3.7 节）
 *
 * 只读元数据表 request_log，绝不返回任何请求/响应正文。
 * cached_tokens 为 NULL 时接口返回 null，前端据此区分「命中 0」与「上游不支持」。
 */

const DEFAULT_LOG_LIMIT = 100;
const MAX_LOG_LIMIT = 500;
// apiKey 打码阈值：短于这个长度一律显示 ***，避免打码后等于明文
const MIN_MASKABLE_KEY_LENGTH = 16;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type RequestLogRow = {
    id: number;
    user_id: string | null;
    api_key: string | null;
    model: string | null;
    channel_key: string | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    cached_tokens: number | null;
    total_tokens: number | null;
    cost_raw: number | null;
    stream: number | null;
    status: number | null;
    latency_ms: number | null;
    upstream_latency_ms: number | null;
    error_code: string | null;
    created_at: string;
    user_email: string | null;
};

type LogQueryFilters = {
    whereSql: string;
    params: unknown[];
};

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401 | 403 | 404 | 500
) => {
    return c.json({ success: false, message }, status);
};

const toSafeInt = (value: unknown, fallback = 0): number => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return Math.trunc(parsed);
};

// NULL 必须原样保留：这是「上游未提供」的唯一表达
const toNullableInt = (value: unknown): number | null => {
    if (value === null || value === undefined) {
        return null;
    }

    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return null;
    }

    return Math.trunc(parsed);
};

const toNullableNumber = (value: unknown): number | null => {
    if (value === null || value === undefined) {
        return null;
    }

    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return null;
    }

    return parsed;
};

// 打码规则与用户侧一致：前 8 + "..." + 后 4
const maskApiKey = (key: string | null): string | null => {
    if (!key) {
        return null;
    }

    if (key.length < MIN_MASKABLE_KEY_LENGTH) {
        return "***";
    }

    return `${key.slice(0, 8)}...${key.slice(-4)}`;
};

const parseLimit = (raw: string | undefined, fallback: number, max: number): number => {
    if (!raw) {
        return fallback;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }

    const normalized = Math.trunc(parsed);
    if (normalized < 1) {
        return fallback;
    }

    return Math.min(normalized, max);
};

const parseOffset = (raw: string | undefined): number => {
    if (!raw) {
        return 0;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
        return 0;
    }

    return Math.max(0, Math.trunc(parsed));
};

/**
 * 构造筛选条件（3.4 与 3.5 共用）
 *
 * 时间参数支持 `YYYY-MM-DD` 与完整时间两种写法：
 * - from 按当天 00:00:00 起算
 * - to 为纯日期时包含当天整天，避免「查到昨天为止」这种直觉落差
 *
 * alias 用于列表查询（request_log r）：条件里的列名统一加前缀，
 * 避免 JOIN users 后出现同名列歧义。空字符串表示单表查询。
 */
const buildLogFilters = (
    c: Context<HonoCustomType>,
    alias = ""
): LogQueryFilters | { error: string } => {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const col = (name: string): string => (alias ? `${alias}.${name}` : name);

    const userId = (c.req.query("userId") || "").trim();
    if (userId) {
        conditions.push(`${col("user_id")} = ?`);
        params.push(userId);
    }

    // apiKey 过滤接受完整明文 key；列表返回的仍是打码值
    const apiKey = (c.req.query("apiKey") || "").trim();
    if (apiKey) {
        conditions.push(`${col("api_key")} = ?`);
        params.push(apiKey);
    }

    const model = (c.req.query("model") || "").trim();
    if (model) {
        conditions.push(`${col("model")} = ?`);
        params.push(model);
    }

    const statusRaw = (c.req.query("status") || "").trim();
    if (statusRaw) {
        const status = Number(statusRaw);
        if (!Number.isFinite(status)) {
            return { error: "status 必须是数字状态码" };
        }
        conditions.push(`${col("status")} = ?`);
        params.push(Math.trunc(status));
    }

    const from = (c.req.query("from") || "").trim();
    if (from) {
        if (Number.isNaN(Date.parse(from))) {
            return { error: "from 不是合法时间" };
        }
        conditions.push(`${col("created_at")} >= datetime(?)`);
        params.push(from);
    }

    const to = (c.req.query("to") || "").trim();
    if (to) {
        if (Number.isNaN(Date.parse(to))) {
            return { error: "to 不是合法时间" };
        }
        if (DATE_ONLY_PATTERN.test(to)) {
            // 纯日期包含当天：用 date(?,'+1 day') 做右开区间
            conditions.push(`${col("created_at")} < date(?, '+1 day')`);
            params.push(to);
        } else {
            conditions.push(`${col("created_at")} <= datetime(?)`);
            params.push(to);
        }
    }

    return {
        whereSql: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
        params,
    };
};

const toLogItem = (row: RequestLogRow) => {
    return {
        id: toSafeInt(row.id, 0),
        userId: row.user_id || null,
        userEmail: row.user_email || null,
        apiKey: maskApiKey(row.api_key),
        model: row.model || null,
        channelKey: row.channel_key || null,
        promptTokens: toNullableInt(row.prompt_tokens),
        completionTokens: toNullableInt(row.completion_tokens),
        // 上游未提供保持 null
        cachedTokens: toNullableInt(row.cached_tokens),
        totalTokens: toNullableInt(row.total_tokens),
        costRaw: toSafeInt(row.cost_raw, 0),
        // stream 为 NULL 表示「写入时未得知」，不能默认当成非流式
        stream: row.stream === null || row.stream === undefined ? null : Boolean(row.stream),
        status: toNullableInt(row.status),
        latencyMs: toNullableInt(row.latency_ms),
        upstreamLatencyMs: toNullableInt(row.upstream_latency_ms),
        errorCode: row.error_code || null,
        createdAt: row.created_at,
    };
};

// GET /api/admin/logs — 请求日志查询（3.4）
export class AdminLogListEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Query request logs",
        responses: {
            ...CommonSuccessfulResponse(z.object({
                total: z.number().int(),
                items: z.array(z.any()),
                cleanupRan: z.boolean(),
                deletedByCleanup: z.number().int(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const filters = buildLogFilters(c, "r");
        if ("error" in filters) {
            return fail(c, filters.error, 400);
        }

        const limit = parseLimit(c.req.query("limit"), DEFAULT_LOG_LIMIT, MAX_LOG_LIMIT);
        const offset = parseOffset(c.req.query("offset"));

        // 契约 3.7：管理员访问日志时惰性清理过期数据
        const cleanup = await maybeCleanupRequestLogs(c);

        const countRow = await c.env.DB.prepare(
            `SELECT COUNT(*) AS total FROM request_log r ${filters.whereSql}`
        ).bind(...filters.params).first<{ total: number | null }>();

        // LEFT JOIN users 只为补 userEmail；系统 key 的日志 user_id 为 NULL，仍应出现在列表里
        const result = await c.env.DB.prepare(
            `SELECT
                r.id AS id,
                r.user_id AS user_id,
                r.api_key AS api_key,
                r.model AS model,
                r.channel_key AS channel_key,
                r.prompt_tokens AS prompt_tokens,
                r.completion_tokens AS completion_tokens,
                r.cached_tokens AS cached_tokens,
                r.total_tokens AS total_tokens,
                r.cost_raw AS cost_raw,
                r.stream AS stream,
                r.status AS status,
                r.latency_ms AS latency_ms,
                r.upstream_latency_ms AS upstream_latency_ms,
                r.error_code AS error_code,
                r.created_at AS created_at,
                u.email AS user_email
             FROM request_log r
             LEFT JOIN users u ON u.id = r.user_id
             ${filters.whereSql}
             ORDER BY r.created_at DESC, r.id DESC
             LIMIT ? OFFSET ?`
        ).bind(...filters.params, limit, offset).all<RequestLogRow>();

        return {
            success: true,
            data: {
                total: Math.max(0, toSafeInt(countRow?.total, 0)),
                items: (result.results || []).map(toLogItem),
                cleanupRan: cleanup.ran,
                deletedByCleanup: cleanup.deleted,
            },
        } as CommonResponse;
    }
}

// GET /api/admin/logs/stats — 统计与上游支持率（3.5）
export class AdminLogStatsEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Get request log statistics and cache support rate",
        responses: {
            ...CommonSuccessfulResponse(z.any()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const filters = buildLogFilters(c);
        if ("error" in filters) {
            return fail(c, filters.error, 400);
        }

        const row = await c.env.DB.prepare(
            `SELECT
                COUNT(*) AS total_requests,
                SUM(CASE WHEN status >= 400 OR error_code IS NOT NULL THEN 1 ELSE 0 END) AS failed_requests,
                SUM(CASE WHEN cached_tokens IS NOT NULL THEN 1 ELSE 0 END) AS supported_requests,
                SUM(prompt_tokens) AS prompt_tokens,
                SUM(completion_tokens) AS completion_tokens,
                SUM(cached_tokens) AS cached_tokens,
                SUM(cost_raw) AS cost_raw,
                AVG(latency_ms) AS avg_latency_ms
             FROM request_log
             ${filters.whereSql}`
        ).bind(...filters.params).first<{
            total_requests: number | null;
            failed_requests: number | null;
            supported_requests: number | null;
            prompt_tokens: number | null;
            completion_tokens: number | null;
            cached_tokens: number | null;
            cost_raw: number | null;
            avg_latency_ms: number | null;
        }>();

        // cacheHitRate 只在 cached_tokens 非 NULL 的请求上算：SUM(cached)/SUM(prompt)
        const cacheRow = await c.env.DB.prepare(
            `SELECT
                SUM(cached_tokens) AS cached_tokens,
                SUM(prompt_tokens) AS prompt_tokens
             FROM request_log
             ${filters.whereSql}
             ${filters.whereSql ? "AND" : "WHERE"} cached_tokens IS NOT NULL`
        ).bind(...filters.params).first<{
            cached_tokens: number | null;
            prompt_tokens: number | null;
        }>();

        const totalRequests = Math.max(0, toSafeInt(row?.total_requests, 0));
        const failedRequests = Math.max(0, toSafeInt(row?.failed_requests, 0));
        const successRequests = Math.max(0, totalRequests - failedRequests);
        const supportedRequests = Math.max(0, toSafeInt(row?.supported_requests, 0));

        const cacheCached = toNullableNumber(cacheRow?.cached_tokens);
        const cachePrompt = toNullableNumber(cacheRow?.prompt_tokens);
        // 分母为 0 或全部 NULL 时返回 null，不返回 0
        const cacheHitRate = cacheCached !== null && cachePrompt !== null && cachePrompt > 0
            ? Number((cacheCached / cachePrompt).toFixed(4))
            : null;

        const avgLatencyMs = toNullableNumber(row?.avg_latency_ms);
        const unsupportedRate = totalRequests > 0
            ? Math.round(((totalRequests - supportedRequests) / totalRequests) * 100)
            : 0;

        return {
            success: true,
            data: {
                totalRequests,
                successRequests,
                failedRequests,
                promptTokens: Math.max(0, toSafeInt(row?.prompt_tokens, 0)),
                completionTokens: Math.max(0, toSafeInt(row?.completion_tokens, 0)),
                // 全部为 NULL 时 SUM 结果是 NULL，接口如实返回 null
                cachedTokens: toNullableInt(row?.cached_tokens),
                costRaw: Math.max(0, toSafeInt(row?.cost_raw, 0)),
                avgLatencyMs: avgLatencyMs === null ? null : Math.round(avgLatencyMs),
                cacheHitRate,
                cacheSupport: {
                    supportedRequests,
                    totalRequests,
                    // 0% 时别写成「0% 的请求…」，那句话读起来像「没有请求」而不是「全都支持」
                    note: totalRequests === 0
                        ? "暂无请求数据"
                        : unsupportedRate === 0
                            ? `全部 ${totalRequests} 条请求上游都返回了 cached_tokens`
                            : `${unsupportedRate}% 的请求上游未返回 cached_tokens`,
                },
            },
        } as CommonResponse;
    }
}

// DELETE /api/admin/logs — 手动清理（3.6）
export class AdminLogDeleteEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Delete request logs before a date or all logs",
        responses: {
            ...CommonSuccessfulResponse(z.object({
                deleted: z.number().int(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const allRaw = (c.req.query("all") || "").trim().toLowerCase();
        const before = (c.req.query("before") || "").trim();

        // all=true 表示清空全部（二次确认由前端负责）
        if (allRaw === "true" || allRaw === "1") {
            const result = await c.env.DB.prepare(
                `DELETE FROM request_log`
            ).run();

            return {
                success: true,
                data: { deleted: Math.max(0, toSafeInt(result.meta?.changes, 0)) },
            } as CommonResponse;
        }

        if (!before) {
            return fail(c, "请提供 before 参数（YYYY-MM-DD）或 all=true", 400);
        }

        if (!DATE_ONLY_PATTERN.test(before) || Number.isNaN(Date.parse(before))) {
            return fail(c, "before 必须是 YYYY-MM-DD 格式的日期", 400);
        }

        // 删除该日期之前（不含当天）的日志
        const result = await c.env.DB.prepare(
            `DELETE FROM request_log WHERE created_at < date(?)`
        ).bind(before).run();

        return {
            success: true,
            data: { deleted: Math.max(0, toSafeInt(result.meta?.changes, 0)) },
        } as CommonResponse;
    }
}

// GET /api/admin/logs/retention — 读取保留天数（3.7）
export class AdminLogRetentionGetEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Get request log retention days",
        responses: {
            ...CommonSuccessfulResponse(z.object({
                days: z.number().int(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const days = await getLogRetentionDays(c);

        return {
            success: true,
            data: { days },
        } as CommonResponse;
    }
}

// POST /api/admin/logs/retention — 保存保留天数（3.7）
export class AdminLogRetentionUpdateEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Update request log retention days",
        request: {
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            days: z.number().int(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(z.object({
                days: z.number().int(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        let body: { days?: unknown };
        try {
            body = await c.req.json<{ days?: unknown }>();
        } catch {
            return fail(c, "请求体不是合法的 JSON", 400);
        }

        const parsed = Number(body.days);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_LOG_RETENTION_DAYS) {
            return fail(
                c,
                `days 必须是 0 到 ${MAX_LOG_RETENTION_DAYS} 之间的整数（0 表示永久保留）`,
                400
            );
        }

        const saved = await saveLogRetentionDays(c, parsed);

        return {
            success: true,
            data: { days: saved },
        } as CommonResponse;
    }
}