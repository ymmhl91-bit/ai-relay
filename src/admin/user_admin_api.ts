import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";
import { hashPassword } from "../user/crypto";
import { maybeCleanupRequestLogs } from "./request_log";

/**
 * 管理员用户面板接口（契约第 3.1 ~ 3.3 节）
 *
 * 红线 1：绝不返回 password_hash。
 * 做法是双保险 —— SQL 里不 SELECT password_hash，JS 侧再按白名单逐字段构造返回对象，
 * 不使用展开语法，也不直接返回数据库行。
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_DISPLAY_NAME_LENGTH = 32;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
// 契约第 3.2 节：status 只接受 active / disabled
const ALLOWED_STATUS = new Set(["active", "disabled"]);
// -1 表示无限额度
const UNLIMITED_QUOTA = -1;

// 管理员视角的用户行：只包含白名单需要的列，password_hash 根本不在查询结果里
type AdminUserRow = {
    id: string;
    email: string;
    display_name: string;
    role: string;
    status: string;
    quota_total: number | null;
    created_at: string;
    used_total: number | null;
    key_count: number | null;
    request_count: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    cached_tokens: number | null;
    last_active_at: string | null;
};

type AdminUserItem = {
    id: string;
    email: string;
    displayName: string;
    role: string;
    status: string;
    quotaTotal: number;
    quotaUsed: number;
    quotaRemaining: number;
    tokenCount: number;
    requestCount: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number | null;
    lastActiveAt: string | null;
    createdAt: string;
};

const adminUserItemSchema = z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string(),
    role: z.string(),
    status: z.string(),
    quotaTotal: z.number().int(),
    quotaUsed: z.number().int(),
    quotaRemaining: z.number().int(),
    tokenCount: z.number().int(),
    requestCount: z.number().int(),
    promptTokens: z.number().int(),
    completionTokens: z.number().int(),
    cachedTokens: z.number().int().nullable(),
    lastActiveAt: z.string().nullable(),
    createdAt: z.string(),
});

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

// 上游未提供缓存 token 时 SUM 返回 NULL，这里必须保持 null，不能退化成 0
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

// LIKE 通配符转义：管理员搜到含 % 或 _ 的邮箱时不会被当成通配符
const escapeLike = (value: string): string => {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`);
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

// 白名单构造：只有这里列出的字段会出现在响应里
const toUserItem = (row: AdminUserRow): AdminUserItem => {
    const quotaTotal = toSafeInt(row.quota_total, 0);
    const quotaUsed = Math.max(0, toSafeInt(row.used_total, 0));
    const quotaRemaining = quotaTotal === UNLIMITED_QUOTA
        ? UNLIMITED_QUOTA
        : Math.max(0, quotaTotal - quotaUsed);

    return {
        id: row.id,
        email: row.email,
        displayName: row.display_name || "",
        role: row.role,
        status: row.status,
        quotaTotal,
        quotaUsed,
        quotaRemaining,
        tokenCount: Math.max(0, toSafeInt(row.key_count, 0)),
        requestCount: Math.max(0, toSafeInt(row.request_count, 0)),
        promptTokens: Math.max(0, toSafeInt(row.prompt_tokens, 0)),
        completionTokens: Math.max(0, toSafeInt(row.completion_tokens, 0)),
        cachedTokens: toNullableInt(row.cached_tokens),
        lastActiveAt: row.last_active_at || null,
        createdAt: row.created_at,
    };
};

/**
 * 统一查询用户列表（可带 id 过滤 / 关键字过滤 / 分页）
 *
 * 聚合说明：
 * - quotaUsed = 该用户所有 key 的 usage 之和（api_token.owner_user_id 归属）
 * - requestCount 与三项 token 来自 request_log 聚合
 * - cachedTokens 全为 NULL 时 SUM 结果为 NULL，原样返回 null
 */
const fetchUserRows = async (
    c: Context<HonoCustomType>,
    options: { id?: string; keyword?: string; limit?: number; offset?: number }
): Promise<AdminUserRow[]> => {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.id) {
        conditions.push("u.id = ?");
        params.push(options.id);
    }

    if (options.keyword) {
        const likeValue = `%${escapeLike(options.keyword)}%`;
        conditions.push("(u.email LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')");
        params.push(likeValue, likeValue);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const pagingSql = options.limit === undefined
        ? ""
        : "LIMIT ? OFFSET ?";

    if (options.limit !== undefined) {
        params.push(options.limit, options.offset ?? 0);
    }

    // 绝不 SELECT *：password_hash 从查询层就不取
    const result = await c.env.DB.prepare(
        `SELECT
            u.id AS id,
            u.email AS email,
            u.display_name AS display_name,
            u.role AS role,
            u.status AS status,
            u.quota_total AS quota_total,
            u.created_at AS created_at,
            COALESCE(t.used_total, 0) AS used_total,
            COALESCE(t.key_count, 0) AS key_count,
            COALESCE(l.request_count, 0) AS request_count,
            l.prompt_tokens AS prompt_tokens,
            l.completion_tokens AS completion_tokens,
            l.cached_tokens AS cached_tokens,
            l.last_active_at AS last_active_at
         FROM users u
         LEFT JOIN (
            SELECT owner_user_id AS owner_id,
                   SUM(usage) AS used_total,
                   COUNT(*) AS key_count
            FROM api_token
            GROUP BY owner_user_id
         ) t ON t.owner_id = u.id
         LEFT JOIN (
            SELECT user_id AS uid,
                   COUNT(*) AS request_count,
                   SUM(prompt_tokens) AS prompt_tokens,
                   SUM(completion_tokens) AS completion_tokens,
                   SUM(cached_tokens) AS cached_tokens,
                   MAX(created_at) AS last_active_at
            FROM request_log
            WHERE user_id IS NOT NULL
            GROUP BY user_id
         ) l ON l.uid = u.id
         ${whereSql}
         ORDER BY u.created_at DESC, u.id ASC
         ${pagingSql}`
    ).bind(...params).all<AdminUserRow>();

    return result.results || [];
};

const countUsers = async (
    c: Context<HonoCustomType>,
    keyword?: string
): Promise<number> => {
    if (!keyword) {
        const row = await c.env.DB.prepare(
            `SELECT COUNT(*) AS total FROM users`
        ).first<{ total: number | null }>();
        return Math.max(0, toSafeInt(row?.total, 0));
    }

    const likeValue = `%${escapeLike(keyword)}%`;
    const row = await c.env.DB.prepare(
        `SELECT COUNT(*) AS total FROM users u
         WHERE u.email LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\'`
    ).bind(likeValue, likeValue).first<{ total: number | null }>();

    return Math.max(0, toSafeInt(row?.total, 0));
};

// GET /api/admin/users — 用户列表（3.1）
export class AdminUserListEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "List users with quota and usage summary",
        responses: {
            ...CommonSuccessfulResponse(z.object({
                total: z.number().int(),
                items: z.array(adminUserItemSchema),
                cleanupRan: z.boolean(),
                deletedByCleanup: z.number().int(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const limit = parseLimit(c.req.query("limit"), DEFAULT_LIMIT, MAX_LIMIT);
        const offset = parseOffset(c.req.query("offset"));
        const keyword = (c.req.query("q") || "").trim();

        // 契约 3.7：管理员访问用户列表时惰性清理过期日志
        const cleanup = await maybeCleanupRequestLogs(c);

        const total = await countUsers(c, keyword || undefined);
        const rows = await fetchUserRows(c, {
            keyword: keyword || undefined,
            limit,
            offset,
        });

        return {
            success: true,
            data: {
                total,
                items: rows.map(toUserItem),
                cleanupRan: cleanup.ran,
                deletedByCleanup: cleanup.deleted,
            },
        } as CommonResponse;
    }
}

type UpdateUserBody = {
    quotaTotal?: unknown;
    status?: unknown;
    displayName?: unknown;
};

// PATCH /api/admin/users/:id — 改额度 / 状态 / 显示名（3.2）
export class AdminUserUpdateEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Update user quota, status or display name",
        request: {
            params: z.object({
                id: z.string().describe("User id"),
            }),
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            quotaTotal: z.union([z.literal(-1), z.number().int().nonnegative()]).optional(),
                            status: z.enum(["active", "disabled"]).optional(),
                            displayName: z.string().optional(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(adminUserItemSchema),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const userId = (c.req.param("id") || "").trim();
        if (!userId) {
            return fail(c, "缺少用户 ID", 400);
        }

        let body: UpdateUserBody;
        try {
            body = await c.req.json<UpdateUserBody>();
        } catch {
            return fail(c, "请求体不是合法的 JSON", 400);
        }

        const assignments: string[] = [];
        const params: unknown[] = [];

        if (body.quotaTotal !== undefined && body.quotaTotal !== null) {
            const parsed = Number(body.quotaTotal);
            if (!Number.isInteger(parsed) || (parsed !== UNLIMITED_QUOTA && parsed < 0)) {
                return fail(c, "quotaTotal 必须是 -1 或非负整数", 400);
            }
            assignments.push("quota_total = ?");
            params.push(parsed);
        }

        if (body.status !== undefined && body.status !== null) {
            const status = typeof body.status === "string" ? body.status.trim() : "";
            if (!ALLOWED_STATUS.has(status)) {
                return fail(c, "status 只能是 active 或 disabled", 400);
            }
            assignments.push("status = ?");
            params.push(status);
        }

        if (body.displayName !== undefined && body.displayName !== null) {
            const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
            if (displayName.length > MAX_DISPLAY_NAME_LENGTH) {
                return fail(c, `显示名不能超过 ${MAX_DISPLAY_NAME_LENGTH} 个字符`, 400);
            }
            assignments.push("display_name = ?");
            params.push(displayName);
        }

        if (assignments.length === 0) {
            return fail(c, "没有需要修改的字段", 400);
        }

        assignments.push("updated_at = datetime('now')");
        params.push(userId);

        const updateResult = await c.env.DB.prepare(
            `UPDATE users SET ${assignments.join(", ")} WHERE id = ?`
        ).bind(...params).run();

        if (!updateResult.meta?.changes) {
            return fail(c, "用户不存在", 404);
        }

        const rows = await fetchUserRows(c, { id: userId });
        if (rows.length === 0) {
            return fail(c, "用户不存在", 404);
        }

        return {
            success: true,
            data: toUserItem(rows[0]),
        } as CommonResponse;
    }
}

type ResetPasswordBody = {
    password?: unknown;
};

// POST /api/admin/users/:id/password — 重置密码（3.3）
export class AdminUserPasswordEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Reset user password and invalidate all sessions",
        request: {
            params: z.object({
                id: z.string().describe("User id"),
            }),
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            password: z.string(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const userId = (c.req.param("id") || "").trim();
        if (!userId) {
            return fail(c, "缺少用户 ID", 400);
        }

        let body: ResetPasswordBody;
        try {
            body = await c.req.json<ResetPasswordBody>();
        } catch {
            return fail(c, "请求体不是合法的 JSON", 400);
        }

        const password = typeof body.password === "string" ? body.password : "";
        if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
            return fail(
                c,
                `密码长度需在 ${MIN_PASSWORD_LENGTH} 到 ${MAX_PASSWORD_LENGTH} 位之间`,
                400
            );
        }

        const existing = await c.env.DB.prepare(
            `SELECT id FROM users WHERE id = ?`
        ).bind(userId).first<{ id: string }>();

        if (!existing?.id) {
            return fail(c, "用户不存在", 404);
        }

        // 只允许 hashPassword 覆盖，明文永不落库
        const passwordHash = await hashPassword(password);

        // 改密码与清会话放在同一个 batch（D1 batch 是事务），避免出现「密码已换但旧会话仍有效」
        await c.env.DB.batch([
            c.env.DB.prepare(
                `UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`
            ).bind(passwordHash, userId),
            c.env.DB.prepare(
                `DELETE FROM user_session WHERE user_id = ?`
            ).bind(userId),
        ]);

        return c.json({ success: true });
    }
}


/**
 * DELETE /api/admin/users/:id — 删除用户（含关联数据）
 *
 * 为什么需要这个接口：管理端原本只有「改额度 / 改状态 / 改密码」，没有删除。
 * 清理测试账号只能靠直连 D1，等于把危险操作留给手工 SQL。
 *
 * 安全设计（三条，缺一不可）：
 * 1. **必须回传 confirmEmail，且与库里邮箱完全一致**。
 *    只凭 id 删除太危险——列表里一行点错就没了，而账号删掉不可恢复。
 * 2. **不能删自己**。管理员把自己删了就没人能进后台了。
 * 3. **关联数据同一 batch 清理**（D1 batch 是事务）：
 *    留下孤儿 invite_record 会让邀请统计虚高，留下孤儿 api_token
 *    会让「已删除用户」的 Key 继续能用——那是真实的安全漏洞。
 *
 * 不删的：request_log。日志要留痕，且它按 request 记录不按 user，
 * 删了会让用量报表出现无法解释的缺口。
 */
export class AdminUserDeleteEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Delete user and related data (requires confirmEmail)",
        request: {
            params: z.object({
                id: z.string().describe("User id"),
            }),
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            // 二次确认：必须原样回传该用户的邮箱
                            confirmEmail: z.string(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(z.object({
                deletedUser: z.boolean(),
                deletedTokens: z.number(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const userId = (c.req.param("id") || "").trim();
        if (!userId) {
            return fail(c, "缺少用户 ID", 400);
        }

        let body: { confirmEmail?: unknown };
        try {
            body = await c.req.json();
        } catch {
            return fail(c, "请求体不是合法的 JSON", 400);
        }

        const confirmEmail = typeof body.confirmEmail === "string"
            ? body.confirmEmail.trim().toLowerCase()
            : "";

        if (!confirmEmail) {
            return fail(c, "必须回传 confirmEmail 以确认删除", 400);
        }

        const existing = await c.env.DB.prepare(
            `SELECT id, email, role FROM users WHERE id = ?`
        ).bind(userId).first<{ id: string; email: string; role: string }>();

        if (!existing?.id) {
            return fail(c, "用户不存在", 404);
        }

        // 二次确认：邮箱必须完全一致（大小写不敏感，邮箱本身不区分大小写）
        if (existing.email.trim().toLowerCase() !== confirmEmail) {
            return fail(c, "确认邮箱与目标用户不一致，拒绝删除", 400);
        }

        // 不允许删除管理员账号：后台没有「恢复管理员」的入口，
        // 一旦删掉最后一个 admin 就永久锁死后台。
        if (existing.role === "admin") {
            return fail(c, "不能删除管理员账号", 400);
        }

        // 统计一下要清理的 Key 数量，返回给调用方确认副作用范围
        const tokenCountRow = await c.env.DB.prepare(
            `SELECT COUNT(*) AS n FROM api_token WHERE owner_user_id = ?`
        ).bind(userId).first<{ n: number }>();
        const deletedTokens = Math.max(0, Math.trunc(Number(tokenCountRow?.n) || 0));

        // 同一 batch（事务）：先清关联，再删主记录。
        // 顺序很重要——先删 users 会让后面的 WHERE owner_user_id = ? 失去意义。
        await c.env.DB.batch([
            c.env.DB.prepare(`DELETE FROM user_session WHERE user_id = ?`).bind(userId),
            c.env.DB.prepare(`DELETE FROM api_token WHERE owner_user_id = ?`).bind(userId),
            c.env.DB.prepare(
                `DELETE FROM invite_code WHERE owner_user_id = ?`
            ).bind(userId),
            c.env.DB.prepare(
                `DELETE FROM invite_record
                 WHERE invitee_user_id = ? OR inviter_user_id = ?`
            ).bind(userId, userId),
            c.env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(userId),
        ]);

        return c.json({
            success: true,
            data: { deletedUser: true, deletedTokens },
        });
    }
}
