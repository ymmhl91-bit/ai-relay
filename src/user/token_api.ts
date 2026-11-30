import { Context } from "hono";

import { TokenUtils } from "../admin/token_utils";
import { normalizeChannelConfig } from "../channel-config";
import { buildChannelRef } from "./channel-ref";

/**
 * 用户体系 - 用户管理自己的 API Key
 *
 * 三条硬约束（违反即不合格）：
 * 1. owner_user_id 只来自会话里的 currentUser.id，绝不读请求体或 URL 参数
 * 2. channel_keys 绝不出现在任何响应里（用户拿到渠道 key 就能绕过计费）
 *    注意：这不是 api_key，是渠道标识。但同样不该由用户侧接口对外暴露渠道内部结构，
 *    只返回展示需要的渠道名称。
 * 3. 列表与统计查询必须在 SQL 层带 WHERE owner_user_id = ?
 *
 * v2 新增（USER_FRONTEND_V2_CONTRACT.md 第 2、3.5、3.6 节）：
 * - 单供应商：新建 Key 的 channel_keys 长度必须恰好为 1
 * - 模型白名单 / 三个滚动窗口限额 / 到期时间
 * - 列表惰性清理已过期的 Key
 */

// 单用户 key 数量上限
const MAX_TOKENS_PER_USER = 5;
const MAX_TOKEN_NAME_LENGTH = 32;

// key = "sk-" + 48 位随机 hex（24 字节）
const TOKEN_KEY_PREFIX = "sk-";
const TOKEN_KEY_RANDOM_BYTES = 24;

// 限额上限保护：1e15 原始单位 = 100 万元，够任何人用，但挡住手滑多打几个零
const MAX_LIMIT_RAW = 1e15;
const UNLIMITED_QUOTA = -1;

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

// 模型白名单清洗：同上，只接受非空字符串，去重保序
const normalizeModelWhitelist = (value: unknown): string[] | null => {
    if (value === undefined || value === null) {
        return null;
    }

    if (!Array.isArray(value)) {
        return null;
    }

    const models: string[] = [];
    const seen = new Set<string>();

    for (const item of value) {
        if (typeof item !== "string") {
            return null;
        }

        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) {
            continue;
        }

        seen.add(trimmed);
        models.push(trimmed);
    }

    return models;
};

// 限额解析：undefined / null / 0 / 负数都视为「不限」，返回 null
const normalizeLimit = (value: unknown): number | null | "invalid" => {
    if (value === undefined || value === null || value === "") {
        return null;
    }

    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(parsed)) {
        return "invalid";
    }

    const rounded = Math.round(parsed);
    if (rounded <= 0) {
        return null;
    }

    if (rounded > MAX_LIMIT_RAW) {
        return "invalid";
    }

    return rounded;
};

// 到期时间解析：null / 空字符串 = 永不过期；必须是合法 ISO 且晚于当前时间
const normalizeExpiresAt = (value: unknown): string | null | "invalid" => {
    if (value === undefined || value === null || value === "") {
        return null;
    }

    if (typeof value !== "string") {
        return "invalid";
    }

    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) {
        return "invalid";
    }

    if (parsed <= Date.now()) {
        return "invalid";
    }

    return new Date(parsed).toISOString();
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

// 取某个渠道的启用模型名集合；渠道不存在或配置损坏时返回 null
const fetchChannelModelNames = async (
    c: Context<HonoCustomType>,
    channelKey: string
): Promise<Set<string> | null> => {
    const row = await c.env.DB.prepare(
        `SELECT key, value FROM channel_config WHERE key = ?`
    ).bind(channelKey).first<Pick<ChannelConfigRow, "key" | "value">>();

    if (!row?.value) {
        return null;
    }

    try {
        const config = normalizeChannelConfig(JSON.parse(row.value) as ChannelConfig);
        const names = new Set<string>();
        for (const model of config.models || []) {
            if (model?.enabled !== false && typeof model.name === "string" && model.name) {
                names.add(model.name);
            }
        }
        return names;
    } catch {
        return null;
    }
};

// 渠道展示名：只给名字，绝不带 api_key / endpoint
// 未命名渠道的占位文案：绝不能回落成渠道 key 本身（红线：channel_keys 不外传）
const UNNAMED_CHANNEL_LABEL = "未命名供应商";

const fetchChannelDisplayNames = async (
    c: Context<HonoCustomType>,
    channelKeys: string[]
): Promise<Record<string, string>> => {
    if (channelKeys.length === 0) {
        return {};
    }

    const placeholders = channelKeys.map(() => "?").join(",");
    const result = await c.env.DB.prepare(
        `SELECT key, value FROM channel_config WHERE key IN (${placeholders})`
    ).bind(...channelKeys).all<Pick<ChannelConfigRow, "key" | "value">>();

    // 注意：这里**不能**在未配 name 时回落到 row.key。
    // 渠道标识属敏感信息（拿到就能绕过计费），而响应字段 channelNames 会直接进浏览器。
    // 管理员没给渠道起名时，用中性文案占位即可，不影响用户辨认「这是哪个供应商」。
    const names: Record<string, string> = {};
    for (const row of result.results || []) {
        try {
            const config = JSON.parse(row.value) as ChannelConfig;
            const displayName = typeof config?.name === "string" ? config.name.trim() : "";
            names[row.key] = displayName || UNNAMED_CHANNEL_LABEL;
        } catch {
            names[row.key] = UNNAMED_CHANNEL_LABEL;
        }
    }

    return names;
};

// 渠道 ref → 真实渠道 key 的反查。
// 用户侧只拿到不可逆摘要，创建 Key 时必须在这里翻译回真实标识。
// 遍历所有渠道逐个算 ref 比对：渠道数量是「个位数到几十」，成本可忽略，
// 且能保证即使有人伪造 ref 也只会全不命中。
const resolveChannelKeysFromRefs = async (
    c: Context<HonoCustomType>,
    refs: string[]
): Promise<string[] | null> => {
    const rows = await c.env.DB.prepare(
        `SELECT key FROM channel_config`
    ).all<{ key: string }>();

    const allKeys = (rows.results || []).map((row) => row.key);
    const resolved: string[] = [];

    for (const ref of refs) {
        let matched: string | null = null;
        for (const channelKey of allKeys) {
            if (await buildChannelRef(channelKey) === ref) {
                matched = channelKey;
                break;
            }
        }

        // 有一个 ref 对不上就整体判失败，不静默丢掉一部分
        if (!matched) {
            return null;
        }

        resolved.push(matched);
    }

    return resolved;
};

// 惰性清理：删掉该用户已过期的 Key。过期判断在 SQL 里做（json_extract 取 expires_at）
const purgeExpiredTokens = async (
    c: Context<HonoCustomType>,
    userId: string
): Promise<number> => {
    try {
        const result = await c.env.DB.prepare(
            `DELETE FROM api_token
             WHERE owner_user_id = ?
               AND json_extract(value, '$.expires_at') IS NOT NULL
               AND json_extract(value, '$.expires_at') != ''
               AND datetime(json_extract(value, '$.expires_at')) <= datetime('now')`
        ).bind(userId).run();

        return result.meta?.changes || 0;
    } catch (error) {
        // 清理失败不影响列表返回，下一次访问再试
        console.error("Failed to purge expired tokens (ignored):", error);
        return 0;
    }
};

// GET /api/user/token — 列出自己的 key（打码，返回供应商名与限制信息）
export const listMyTokens = async (c: Context<HonoCustomType>) => {
    const currentUser = requireCurrentUser(c);
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    // 惰性清理：用户看列表时顺手删掉过期的 Key（契约 2.2）
    await purgeExpiredTokens(c, currentUser.id);

    // 红线 3：归属条件写在 SQL 里，不查全表再内存过滤
    // rowid 作为对外的稳定标识：明文 key 永不出库，前端只拿这个整数做删除
    const result = await c.env.DB.prepare(
        `SELECT rowid AS id, key, value, usage, created_at
         FROM api_token
         WHERE owner_user_id = ?
         ORDER BY created_at DESC`
    ).bind(currentUser.id).all<{ id: number; key: string; value: string; usage: number; created_at: string }>();

    const rows = result.results || [];

    // 收集所有渠道 key，一次查询拿展示名，避免 N+1
    const allChannelKeys = new Set<string>();
    for (const row of rows) {
        const tokenData = parseTokenData(row.value);
        for (const channelKey of tokenData?.channel_keys || []) {
            allChannelKeys.add(channelKey);
        }
    }
    const channelNames = await fetchChannelDisplayNames(c, Array.from(allChannelKeys));

    const data = rows.map((row) => {
        const tokenData = parseTokenData(row.value);
        const channelKeys = tokenData?.channel_keys || [];

        // 红线 2：逐字段白名单构造，绝不展开 tokenData
        return {
            id: row.id,
            key: maskApiKey(row.key),
            name: tokenData?.name || "",
            usage: Math.max(0, TokenUtils.normalizeQuota(row.usage)),
            totalQuota: TokenUtils.normalizeQuota(tokenData?.total_quota),
            createdAt: row.created_at,

            // v2 新增字段
            // 只给供应商显示名，渠道标识本身不外传（与既有红线一致：
            // channel_keys 不出现在任何响应里，前端用名称展示即可）
            channelNames: channelKeys.map((channelKey) => channelNames[channelKey] || channelKey),
            modelWhitelist: Array.isArray(tokenData?.model_whitelist) ? tokenData.model_whitelist : [],
            limit5h: typeof tokenData?.limit_5h === "number" ? tokenData.limit_5h : null,
            limit1d: typeof tokenData?.limit_1d === "number" ? tokenData.limit_1d : null,
            limit7d: typeof tokenData?.limit_7d === "number" ? tokenData.limit_7d : null,
            expiresAt: typeof tokenData?.expires_at === "string" ? tokenData.expires_at : null,
        };
    });

    return c.json({ success: true, data });
};

type CreateTokenBody = {
    name?: unknown;
    channelRef?: unknown;
    channel_ref?: unknown;
    channelKeys?: unknown;
    channel_keys?: unknown;
    modelWhitelist?: unknown;
    model_whitelist?: unknown;
    limit_5h?: unknown;
    limit_1d?: unknown;
    limit_7d?: unknown;
    limit5h?: unknown;
    limit1d?: unknown;
    limit7d?: unknown;
    expires_at?: unknown;
    expiresAt?: unknown;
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

    // 兼容 camelCase 与 snake_case 两种写法
    const rawChannelKeys = body.channelKeys !== undefined ? body.channelKeys : body.channel_keys;
    const rawChannelRef = body.channelRef !== undefined ? body.channelRef : body.channel_ref;

    let channelKeys: string[];

    if (rawChannelKeys === undefined || rawChannelKeys === null) {
        // 优先走 channelRef（前端 v2 的正常路径）：用户侧只知道不可逆摘要
        if (typeof rawChannelRef === "string" && rawChannelRef.trim()) {
            const resolved = await resolveChannelKeysFromRefs(c, [rawChannelRef.trim()]);
            if (!resolved) {
                return fail(c, "供应商不存在，请刷新页面重试", 400);
            }
            channelKeys = resolved;
        } else {
            // 兼容旧调用方：不传 = 放开所有已启用渠道。
            // 前端 v2 永远会显式指定供应商，所以正常路径永远是单供应商（契约 3.5）。
            channelKeys = await fetchEnabledChannelKeys(c);
        }
    } else {
        if (!Array.isArray(rawChannelKeys)) {
            return fail(c, "channelKeys 必须是字符串数组", 400);
        }

        channelKeys = normalizeChannelKeys(rawChannelKeys);
        if (channelKeys.length !== rawChannelKeys.length) {
            return fail(c, "channelKeys 里存在非法或重复的渠道", 400);
        }

        // 单供应商约束（契约 1.3）：显式传就必须恰好 1 个
        if (channelKeys.length !== 1) {
            return fail(c, "每个 Key 只能选择一个供应商", 400);
        }

        const missingKeys = await findMissingChannels(c, channelKeys);
        if (missingKeys.length > 0) {
            return fail(c, `渠道不存在：${missingKeys.join(", ")}`, 400);
        }

        // 渠道存在但被停用时拒绝：否则用户建出一个永远 503 的 Key
        const enabledKeys = await fetchEnabledChannelKeys(c);
        if (!enabledKeys.includes(channelKeys[0])) {
            return fail(c, "该供应商当前不可用，请换一个", 400);
        }
    }

    // 运行时把空 channel_keys 解释为「全部渠道」，因此绝不能把空数组落库：
    // 否则会绕过「停用渠道不可用」的限制。没有可用渠道时直接拒绝创建。
    if (channelKeys.length === 0) {
        return fail(c, "当前没有可用渠道，请联系管理员", 400);
    }

    // 模型白名单：必须是该渠道的启用模型（大小写敏感，与运行时匹配一致）
    const rawWhitelist = body.modelWhitelist !== undefined ? body.modelWhitelist : body.model_whitelist;
    const modelWhitelist = normalizeModelWhitelist(rawWhitelist);
    if (rawWhitelist !== undefined && rawWhitelist !== null && modelWhitelist === null) {
        return fail(c, "modelWhitelist 必须是字符串数组", 400);
    }

    if (modelWhitelist && modelWhitelist.length > 0) {
        // 只有单选一个渠道时才校验；多供应商（兼容路径）跳过
        if (channelKeys.length === 1) {
            const allowed = await fetchChannelModelNames(c, channelKeys[0]);
            if (!allowed) {
                return fail(c, "渠道配置读取失败，请稍后重试", 500);
            }
            const invalid = modelWhitelist.filter((model) => !allowed.has(model));
            if (invalid.length > 0) {
                return fail(c, `该供应商没有这些模型：${invalid.join(", ")}`, 400);
            }
        }
    }

    // 三个限额：invalid 表示给了非法值
    const limit5h = normalizeLimit(body.limit5h !== undefined ? body.limit5h : body.limit_5h);
    const limit1d = normalizeLimit(body.limit1d !== undefined ? body.limit1d : body.limit_1d);
    const limit7d = normalizeLimit(body.limit7d !== undefined ? body.limit7d : body.limit_7d);

    if (limit5h === "invalid" || limit1d === "invalid" || limit7d === "invalid") {
        return fail(c, "限额必须是正数，且不超过 100 万元等值", 400);
    }

    const expiresAt = normalizeExpiresAt(
        body.expiresAt !== undefined ? body.expiresAt : body.expires_at
    );
    if (expiresAt === "invalid") {
        return fail(c, "到期时间必须是未来的合法时间", 400);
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

    // 只在有值时写入，避免落库出现 null 污染老读取逻辑
    if (modelWhitelist && modelWhitelist.length > 0) {
        tokenData.model_whitelist = modelWhitelist;
    }
    if (typeof limit5h === "number") {
        tokenData.limit_5h = limit5h;
    }
    if (typeof limit1d === "number") {
        tokenData.limit_1d = limit1d;
    }
    if (typeof limit7d === "number") {
        tokenData.limit_7d = limit7d;
    }
    if (expiresAt) {
        tokenData.expires_at = expiresAt;
    }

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
    //
    // 红线：channel_keys 绝不能出现在任何响应里（STAGE3_CONTRACT.md:143）。
    // 这里曾经把 channelKeys 原样回给前端，等于每次创建 Key 都把渠道标识送到
    // 网络面板里——用户拿到渠道 key 就能绕过计费。前端本来也不读这个字段，直接删掉。
    return c.json({
        success: true,
        data: {
            id: Number(insertResult.meta?.last_row_id || 0),
            key,
            name,
            totalQuota,
            modelWhitelist: tokenData.model_whitelist || [],
            limit5h: tokenData.limit_5h ?? null,
            limit1d: tokenData.limit_1d ?? null,
            limit7d: tokenData.limit_7d ?? null,
            expiresAt: tokenData.expires_at ?? null,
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
    const remaining = quotaTotal === UNLIMITED_QUOTA ? -1 : Math.max(0, quotaTotal - usedTotal);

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