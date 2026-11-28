import { Context } from "hono";

import { TokenUtils } from "../admin/token_utils";

/**
 * 用户体系 - 用户管理自己的 API Key
 *
 * 三条硬约束（违反即不合格）：
 * 1. owner_user_id 只来自会话里的 currentUser.id，绝不读请求体或 URL 参数
 * 2. channel_keys 绝不出现在任何响应里（用户拿到渠道 key 就能绕过计费）
 * 3. 列表与统计查询必须在 SQL 层带 WHERE owner_user_id = ?
 */

// 单用户 key 数量上限
const MAX_TOKENS_PER_USER = 5;
const MAX_TOKEN_NAME_LENGTH = 32;

// key = "sk-" + 48 位随机 hex（24 字节）
const TOKEN_KEY_PREFIX = "sk-";
const TOKEN_KEY_RANDOM_BYTES = 24;

const toHex = (bytes: Uint8Array): string => {
    return Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
};

// 生成新的 API Key 明文，只在创建响应里出现一次
const generateApiKey = (): string => {
    return TOKEN_KEY_PREFIX + toHex(crypto.getRandomValues(new Uint8Array(TOKEN_KEY_RANDOM_BYTES)));
};

// 打码：前 8 位 + "..." + 后 4 位；长度不足 16 时一律 ***，避免短 key 被打码后等于明文
const maskApiKey = (key: string): string => {
    if (typeof key !== "string" || key.length < 16) {
        return "***";
    }

    return `${key.slice(0, 8)}...${key.slice(-4)}`;
};

// value 列是 JSON 字符串，解析失败按「无配置」处理，不让脏数据把接口打挂
const parseTokenData = (raw: unknown): ApiTokenData | null => {
    if (typeof raw !== "string" || !raw) {
        return null;
    }

    try {
        const parsed = JSON.parse(raw) as ApiTokenData;
        if (!parsed || typeof parsed !== "object") {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
};

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401 | 403 | 404 | 500
) => {
    return c.json({ success: false, message }, status);
};

// 统一从会话取当前用户，取不到直接 401（本函数不会读请求体/URL 里的任何归属信息）
const requireCurrentUser = (c: Context<HonoCustomType>): UserRow | null => {
    return c.get("currentUser") || null;
};

// 去重并清洗渠道 key 列表：只接受非空字符串，保序
const normalizeChannelKeys = (value: unknown): string[] => {
    if (!Array.isArray(value)) {
        return [];
    }

    const keys: string[] = [];
    const seen = new Set<string>();

    for (const item of value) {
        if (typeof item !== "string") {
            return [];
        }

        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) {
            continue;
        }

        seen.add(trimmed);
        keys.push(trimmed);
    }

    return keys;
};

// 默认可用渠道 = channel_config 里 enabled 不为 false 的那些
const fetchEnabledChannelKeys = async (c: Context<HonoCustomType>): Promise<string[]> => {
    const result = await c.env.DB.prepare(
        `SELECT key, value FROM channel_config`
    ).all<Pick<ChannelConfigRow, "key" | "value">>();

    const enabledKeys: string[] = [];

    for (const row of result.results || []) {
        let enabled = true;

        try {
            const config = JSON.parse(row.value) as ChannelConfig;
            enabled = config?.enabled !== false;
        } catch {
            // 配置解析失败时按默认值（启用）处理，与 channel-config 的默认值保持一致
            enabled = true;
        }

        if (enabled) {
            enabledKeys.push(row.key);
        }
    }

    return enabledKeys;
};

// 校验渠道是否真实存在，返回不存在的那些（空数组表示全部有效）
const findMissingChannels = async (
    c: Context<HonoCustomType>,
    channelKeys: string[]
): Promise<string[]> => {
    if (channelKeys.length === 0) {
        return [];
    }

    const placeholders = channelKeys.map(() => "?").join(",");
    const existing = await c.env.DB.prepare(
        `SELECT key FROM channel_config WHERE key IN (${placeholders})`
    ).bind(...channelKeys).all<{ key: string }>();

    const existingKeys = new Set((existing.results || []).map((row) => row.key));
    return channelKeys.filter((key) => !existingKeys.has(key));
};

// GET /api/user/token — 列出自己的 key（打码，且绝不返回 channel_keys）
export const listMyTokens = async (c: Context<HonoCustomType>) => {
    const currentUser = requireCurrentUser(c);
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    // 红线 3：归属条件写在 SQL 里，不查全表再内存过滤
    // rowid 作为对外的稳定标识：明文 key 永不出库，前端只拿这个整数做删除
    const result = await c.env.DB.prepare(
        `SELECT rowid AS id, key, value, usage, created_at
         FROM api_token
         WHERE owner_user_id = ?
         ORDER BY created_at DESC`
    ).bind(currentUser.id).all<{ id: number; key: string; value: string; usage: number; created_at: string }>();

    const data = (result.results || []).map((row) => {
        const tokenData = parseTokenData(row.value);

        // 红线 2：逐字段白名单构造，绝不展开 tokenData（里面就有 channel_keys）
        return {
            id: row.id,
            key: maskApiKey(row.key),
            name: tokenData?.name || "",
            usage: Math.max(0, TokenUtils.normalizeQuota(row.usage)),
            totalQuota: TokenUtils.normalizeQuota(tokenData?.total_quota),
            createdAt: row.created_at,
        };
    });

    return c.json({ success: true, data });
};

type CreateTokenBody = {
    name?: unknown;
    channelKeys?: unknown;
    channel_keys?: unknown;
};

// POST /api/user/token — 创建自己的 key，完整 key 只在这里返回一次
export const createMyToken = async (c: Context<HonoCustomType>) => {
    const currentUser = requireCurrentUser(c);
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    let body: CreateTokenBody;
    try {
        body = await c.req.json<CreateTokenBody>();
    } catch {
        return fail(c, "请求体不是合法的 JSON", 400);
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 1 || name.length > MAX_TOKEN_NAME_LENGTH) {
        return fail(c, `名称长度需在 1 到 ${MAX_TOKEN_NAME_LENGTH} 个字符之间`, 400);
    }

    // 兼容 camelCase 与 snake_case 两种写法，值都只是渠道白名单，不涉及归属
    const rawChannelKeys = body.channelKeys !== undefined ? body.channelKeys : body.channel_keys;

    let channelKeys: string[];
    if (rawChannelKeys === undefined || rawChannelKeys === null) {
        // 不指定则默认放开所有已启用渠道
        channelKeys = await fetchEnabledChannelKeys(c);
    } else {
        if (!Array.isArray(rawChannelKeys)) {
            return fail(c, "channelKeys 必须是字符串数组", 400);
        }

        channelKeys = normalizeChannelKeys(rawChannelKeys);
        if (channelKeys.length !== rawChannelKeys.length) {
            return fail(c, "channelKeys 里存在非法或重复的渠道", 400);
        }

        if (channelKeys.length === 0) {
            // 显式传空数组与不传等价：只放开已启用渠道。
            // 不能让空数组直接落库——运行时把空 channel_keys 解释为「全部渠道」，
            // 那会绕过「停用渠道不可用」的限制。
            channelKeys = await fetchEnabledChannelKeys(c);
        } else {
            const missingKeys = await findMissingChannels(c, channelKeys);
            if (missingKeys.length > 0) {
                return fail(c, `渠道不存在：${missingKeys.join(", ")}`, 400);
            }
        }
    }

    // 运行时把空 channel_keys 解释为「全部渠道」，因此绝不能把空数组落库：
    // 否则会绕过「停用渠道不可用」的限制。没有可用渠道时直接拒绝创建。
    if (channelKeys.length === 0) {
        return fail(c, "当前没有可用渠道，请联系管理员", 400);
    }

    // 红线 1：额度与归属都取自会话里的用户记录，请求体里的同名字段一律忽略
    const totalQuota = TokenUtils.normalizeQuota(currentUser.quota_total);
    const ownerUserId = currentUser.id;
    const key = generateApiKey();

    const tokenData: ApiTokenData = {
        name,
        channel_keys: channelKeys,
        total_quota: totalQuota,
    };

    // 数量上限写在 INSERT 条件里，并发下也不会突破 5 个
    const insertResult = await c.env.DB.prepare(
        `INSERT INTO api_token (key, value, usage, owner_user_id)
         SELECT ?1, ?2, 0, ?3
         WHERE (SELECT COUNT(*) FROM api_token WHERE owner_user_id = ?3) < ?4`
    ).bind(key, JSON.stringify(tokenData), ownerUserId, MAX_TOKENS_PER_USER).run();

    const insertedChanges = insertResult.meta?.changes || 0;
    if (insertedChanges === 0) {
        return fail(c, `每个用户最多创建 ${MAX_TOKENS_PER_USER} 个 API Key`, 400);
    }

    // 唯一一次返回完整 key；id 供后续删除定位
    return c.json({
        success: true,
        data: {
            id: Number(insertResult.meta?.last_row_id || 0),
            key,
            name,
            totalQuota,
        },
    });
};

// DELETE /api/user/token/:id — 删除自己的 key（按 rowid 定位，明文 key 不参与传输）
export const deleteMyToken = async (c: Context<HonoCustomType>) => {
    const currentUser = requireCurrentUser(c);
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    const rawId = (c.req.param("id") || "").trim();
    if (!rawId) {
        return fail(c, "缺少要删除的 Key", 400);
    }

    // 只接受纯数字 rowid；打码 key 这类字符串一律视为非法参数，
    // 避免「前端传错东西」被误报成「Key 不存在」而掩盖真实问题。
    if (!/^\d+$/.test(rawId)) {
        return fail(c, "无效的 Key 标识", 400);
    }

    const tokenId = Number(rawId);
    if (!Number.isSafeInteger(tokenId) || tokenId <= 0) {
        return fail(c, "无效的 Key 标识", 400);
    }

    // 一条语句同时校验归属并删除：条件写在 WHERE 里，避免「先查后删」之间的归属变化。
    // 删不到（不存在或不属于自己）统一返回 404，不泄露「这个 id 存在」。
    const deleteResult = await c.env.DB.prepare(
        `DELETE FROM api_token WHERE rowid = ? AND owner_user_id = ?`
    ).bind(tokenId, currentUser.id).run();

    const deletedChanges = deleteResult.meta?.changes || 0;
    if (deletedChanges === 0) {
        return fail(c, "Key 不存在", 404);
    }

    return c.json({ success: true });
};

// GET /api/user/usage — 我的用量汇总
export const myUsage = async (c: Context<HonoCustomType>) => {
    const currentUser = requireCurrentUser(c);
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    // 红线 3：聚合也带 WHERE owner_user_id = ?
    const summary = await c.env.DB.prepare(
        `SELECT COALESCE(SUM(usage), 0) AS used_total, COUNT(*) AS key_count
         FROM api_token
         WHERE owner_user_id = ?`
    ).bind(currentUser.id).first<{ used_total: number | null; key_count: number | null }>();

    const quotaTotal = TokenUtils.normalizeQuota(currentUser.quota_total);
    const usedTotal = Math.max(0, Math.round(Number(summary?.used_total) || 0));
    const tokenCount = Math.max(0, Math.round(Number(summary?.key_count) || 0));

    // -1 表示无限额度，原样返回 -1
    const remaining = quotaTotal === -1 ? -1 : Math.max(0, quotaTotal - usedTotal);

    return c.json({
        success: true,
        data: {
            quotaTotal,
            usedTotal,
            remaining,
            tokenCount,
        },
    });
};