import { Context } from "hono";

import { getSetting, saveSetting } from "../utils";

/**
 * 请求日志 - 写入层
 *
 * 硬约束（见 ADMIN_PANEL_CONTRACT.md 第 1.2 节）：
 * 1. 只记录元数据，绝不记录请求正文 / 响应正文 / 系统提示词 / 用户消息内容
 * 2. cached_tokens 上游未提供时必须是 NULL，不是 0
 * 3. 写日志是尽力而为：内部 try/catch 吞掉所有异常，绝不让主请求失败
 */

export interface RequestLogInput {
    userId: string | null;
    apiKey: string;
    model: string;
    channelKey: string;
    promptTokens: number | null;
    completionTokens: number | null;
    cachedTokens: number | null;   // null = 上游未提供
    totalTokens: number | null;
    costRaw: number;
    // 契约第 2 节允许「拿不到就传 null，不要传 0」，故这两项在调用方无从得知时为 null
    stream: boolean | null;
    status: number | null;
    latencyMs: number | null;
    upstreamLatencyMs: number | null;
    errorCode: string | null;
}

// 老数据的归属标记：这类 key 不是真实用户，日志里记 NULL
const SYSTEM_OWNER_ID = "system";

// 未知归属的 api_key 一律按「系统 key」处理
const isSystemOwner = (value: string | null | undefined): boolean => {
    return !value || value === SYSTEM_OWNER_ID;
};

// 数值归一：null / 非法值保持 null（绝不退化成 0），其余取整
const toNullableInt = (value: number | null | undefined): number | null => {
    if (value === null || value === undefined) {
        return null;
    }

    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return null;
    }

    return Math.round(parsed);
};

// 从 api_token 反查归属用户，只取一列，不碰 value（那里有渠道配置）
const resolveOwnerUserId = async (
    c: Context<HonoCustomType>,
    apiKey: string
): Promise<string | null> => {
    if (!apiKey) {
        return null;
    }

    const row = await c.env.DB.prepare(
        `SELECT owner_user_id FROM api_token WHERE key = ?`
    ).bind(apiKey).first<{ owner_user_id: string | null }>();

    return isSystemOwner(row?.owner_user_id) ? null : (row?.owner_user_id ?? null);
};

/**
 * 尽力而为写日志：内部 try/catch 吞掉所有异常，绝不抛出
 *
 * userId 传 null 时会用 apiKey 反查 owner_user_id（系统 key 记 NULL），
 * 这样调用方（processUsage）不必为了写日志多读一次库。
 */
export async function writeRequestLog(
    c: Context<HonoCustomType>,
    input: RequestLogInput
): Promise<void> {
    try {
        const userId = isSystemOwner(input.userId)
            ? await resolveOwnerUserId(c, input.apiKey)
            : input.userId;

        // 显式列名，绝不使用 SELECT * 之类的展开，避免未来加字段时把正文类字段带进来
        await c.env.DB.prepare(
            `INSERT INTO request_log (
                user_id, api_key, model, channel_key,
                prompt_tokens, completion_tokens, cached_tokens, total_tokens,
                cost_raw, stream, status, latency_ms, upstream_latency_ms, error_code
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
            userId,
            input.apiKey || null,
            input.model || null,
            input.channelKey || null,
            toNullableInt(input.promptTokens),
            toNullableInt(input.completionTokens),
            // 红线：上游没给就是 NULL，不能写 0
            toNullableInt(input.cachedTokens),
            toNullableInt(input.totalTokens),
            toNullableInt(input.costRaw) ?? 0,
            // stream 未知时写 NULL，不能默认成 0（0 = 非流式，那是伪造）
            input.stream === null || input.stream === undefined
                ? null
                : (input.stream ? 1 : 0),
            toNullableInt(input.status),
            toNullableInt(input.latencyMs),
            toNullableInt(input.upstreamLatencyMs),
            input.errorCode || null
        ).run();
    } catch (error) {
        // 写日志失败只打日志，绝不向上抛，主请求不受影响
        console.error("Failed to write request log (ignored):", error);
    }
}

/**
 * 日志保留策略（契约 3.7）
 *
 * 配置存在已有 settings 表，key 为 log_retention_days：
 * - 90（默认）：保留 90 天
 * - 0：永久保留
 * - 负数等非法值：按默认值处理
 */
export const LOG_RETENTION_SETTING_KEY = "log_retention_days";
export const DEFAULT_LOG_RETENTION_DAYS = 90;
export const MAX_LOG_RETENTION_DAYS = 3650;

// 惰性清理的触发条件：距上次清理超过 1 小时，或 1% 概率
const CLEANUP_MIN_INTERVAL_MS = 60 * 60 * 1000;
const CLEANUP_RANDOM_CHANCE = 0.01;
const CLEANUP_LAST_RUN_SETTING_KEY = "log_retention_last_cleanup";

export type LogCleanupResult = {
    ran: boolean;
    deleted: number;
};

const normalizeRetentionDays = (value: unknown): number => {
    if (typeof value === "number" && Number.isFinite(value)) {
        const days = Math.trunc(value);
        if (days < 0) {
            return DEFAULT_LOG_RETENTION_DAYS;
        }
        return Math.min(days, MAX_LOG_RETENTION_DAYS);
    }

    if (typeof value === "string" && value.trim().length > 0) {
        return normalizeRetentionDays(Number(value));
    }

    return DEFAULT_LOG_RETENTION_DAYS;
};

// 读取保留天数；配置缺失或损坏都退回默认值，不让清理逻辑因脏数据停摆
export const getLogRetentionDays = async (
    c: Context<HonoCustomType>
): Promise<number> => {
    try {
        const raw = await getSetting(c, LOG_RETENTION_SETTING_KEY);
        if (raw === null || raw === undefined || raw === "") {
            return DEFAULT_LOG_RETENTION_DAYS;
        }
        return normalizeRetentionDays(raw);
    } catch (error) {
        console.error("Failed to read log retention setting:", error);
        return DEFAULT_LOG_RETENTION_DAYS;
    }
};

export const saveLogRetentionDays = async (
    c: Context<HonoCustomType>,
    days: number
): Promise<number> => {
    const normalized = normalizeRetentionDays(days);
    await saveSetting(c, LOG_RETENTION_SETTING_KEY, String(normalized));
    return normalized;
};

// 按保留天数删除过期日志；days <= 0 表示永久保留，不删任何东西
export const purgeExpiredRequestLogs = async (
    c: Context<HonoCustomType>,
    days: number
): Promise<number> => {
    if (!Number.isFinite(days) || days <= 0) {
        return 0;
    }

    const modifier = `-${Math.trunc(days)} days`;
    const result = await c.env.DB.prepare(
        `DELETE FROM request_log WHERE created_at < datetime('now', ?)`
    ).bind(modifier).run();

    return result.meta?.changes || 0;
};

/**
 * 惰性清理：管理员访问日志或用户列表时调用
 *
 * Workers 没有内置 cron 时用这个代替定时任务。内部 try/catch 吞异常，
 * 清理失败不影响接口本身的返回。
 */
export const maybeCleanupRequestLogs = async (
    c: Context<HonoCustomType>
): Promise<LogCleanupResult> => {
    try {
        const lastRunRaw = await getSetting(c, CLEANUP_LAST_RUN_SETTING_KEY);
        const lastRunMs = lastRunRaw ? Date.parse(lastRunRaw) : Number.NaN;
        const elapsedMs = Number.isFinite(lastRunMs) ? Date.now() - lastRunMs : Number.POSITIVE_INFINITY;

        const shouldRun = elapsedMs >= CLEANUP_MIN_INTERVAL_MS
            || Math.random() < CLEANUP_RANDOM_CHANCE;

        if (!shouldRun) {
            return { ran: false, deleted: 0 };
        }

        const days = await getLogRetentionDays(c);
        const deleted = await purgeExpiredRequestLogs(c, days);

        // 记录本次清理时间，避免每个请求都跑一次 DELETE
        await saveSetting(c, CLEANUP_LAST_RUN_SETTING_KEY, new Date().toISOString());

        return { ran: true, deleted };
    } catch (error) {
        console.error("Failed to run lazy request log cleanup (ignored):", error);
        return { ran: false, deleted: 0 };
    }
};