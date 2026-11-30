import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";

/**
 * 管理员邀请码接口
 *
 * 邀请码规则：randomHex(8) 大写，即 16 位大写十六进制字符串。
 */

const INVITE_CODE_BYTES = 8;
const MAX_USES_LIMIT = 100000;
const MAX_NOTE_LENGTH = 200;

// 生成 16 位大写 hex 邀请码
const generateInviteCode = (): string => {
    const bytes = crypto.getRandomValues(new Uint8Array(INVITE_CODE_BYTES));
    return Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
};

const toInviteView = (row: InviteCodeRow) => {
    const bonusRaw = typeof row.signup_bonus === "number" && row.signup_bonus >= 0
        ? Math.round(row.signup_bonus)
        : null;

    return {
        code: row.code,
        createdBy: row.created_by,
        maxUses: row.max_uses,
        usedCount: row.used_count,
        expiresAt: row.expires_at,
        note: row.note,
        // v3：归属与赠送额度。ownerUserId 为 null 表示管理员码。
        ownerUserId: row.owner_user_id ?? null,
        signupBonusRaw: bonusRaw,
        signupBonusYuan: bonusRaw === null ? null : bonusRaw / 1e9,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
};

// 邀请码列表
export class InviteListEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "List invite codes",
        responses: {
            ...CommonSuccessfulResponse(z.array(z.object({
                code: z.string(),
                createdBy: z.string(),
                maxUses: z.number().int(),
                usedCount: z.number().int(),
                expiresAt: z.string().nullable(),
                note: z.string(),
                createdAt: z.string(),
                updatedAt: z.string(),
            }))),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const result = await c.env.DB.prepare(
            `SELECT * FROM invite_code ORDER BY created_at DESC`
        ).all<InviteCodeRow>();

        return {
            success: true,
            data: (result.results || []).map(toInviteView),
        } as CommonResponse;
    }
}

type InviteUpsertBody = {
    max_uses?: unknown;
    expires_at?: unknown;
    note?: unknown;
    signup_bonus_yuan?: unknown;
};

// 新建或更新邀请码
export class InviteUpsertEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Create or update an invite code",
        request: {
            params: z.object({
                // 可选：创建时不带 code（POST /api/admin/invite）由后端自动生成。
                // 必填会导致无参数路由在 chanfana 校验层就 400。
                code: z.string().optional().describe("Invite code"),
            }),
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            max_uses: z.number().int().positive().optional(),
                            expires_at: z.string().nullable().optional(),
                            note: z.string().optional(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(z.object({
                code: z.string(),
                createdBy: z.string(),
                maxUses: z.number().int(),
                usedCount: z.number().int(),
                expiresAt: z.string().nullable(),
                note: z.string(),
                createdAt: z.string(),
                updatedAt: z.string(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const body = await c.req.json<InviteUpsertBody>().catch(() => ({} as InviteUpsertBody));
        const rawCode = c.req.param("code") || "";
        // 路径里没给有效 code 时自动生成一个
        const code = rawCode.trim()
            ? rawCode.trim().toUpperCase()
            : generateInviteCode();

        if (code.length > 64) {
            return c.text("Invalid invite code", 400);
        }

        let maxUses = 1;
        if (body.max_uses !== undefined && body.max_uses !== null) {
            const parsed = Number(body.max_uses);
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_USES_LIMIT) {
                return c.text(`max_uses must be an integer between 1 and ${MAX_USES_LIMIT}`, 400);
            }
            maxUses = parsed;
        }

        let expiresAt: string | null = null;
        if (typeof body.expires_at === "string" && body.expires_at.trim()) {
            const parsedMs = Date.parse(body.expires_at.trim());
            if (!Number.isFinite(parsedMs)) {
                return c.text("expires_at must be a valid date", 400);
            }
            expiresAt = new Date(parsedMs).toISOString();
        }

        const note = typeof body.note === "string" ? body.note.trim().slice(0, MAX_NOTE_LENGTH) : "";

        // 赠送额度：接口收「元」，落库转原始单位（1 元 = 1e9）。
        // 不传则保持 NULL —— 语义是「用全局默认」，对管理员码即 0。
        let signupBonusRaw: number | null = null;
        if (body.signup_bonus_yuan !== undefined && body.signup_bonus_yuan !== null) {
            const yuan = Number(body.signup_bonus_yuan);
            if (!Number.isFinite(yuan) || yuan < 0) {
                return c.text("signup_bonus_yuan must be a non-negative number", 400);
            }
            const raw = Math.round(yuan * 1e9);
            if (raw > 1e15) {
                return c.text("signup_bonus_yuan must not exceed 1,000,000", 400);
            }
            signupBonusRaw = raw;
        }

        // 已存在的邀请码保留 used_count，只更新可配置字段
        await c.env.DB.prepare(
            `INSERT INTO invite_code (code, created_by, max_uses, used_count, expires_at, note, signup_bonus)
             VALUES (?1, 'admin', ?2, 0, ?3, ?4, ?5)
             ON CONFLICT(code) DO UPDATE SET
                max_uses = excluded.max_uses,
                expires_at = excluded.expires_at,
                note = excluded.note,
                signup_bonus = excluded.signup_bonus,
                updated_at = datetime('now')`
        ).bind(code, maxUses, expiresAt, note, signupBonusRaw).run();

        const row = await c.env.DB.prepare(
            `SELECT * FROM invite_code WHERE code = ?`
        ).bind(code).first<InviteCodeRow>();

        if (!row) {
            return c.text("Failed to upsert invite code", 500);
        }

        return {
            success: true,
            data: toInviteView(row),
        } as CommonResponse;
    }
}

// 删除邀请码
export class InviteDeleteEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Delete an invite code",
        request: {
            params: z.object({
                // 可选：创建时不带 code（POST /api/admin/invite）由后端自动生成。
                // 必填会导致无参数路由在 chanfana 校验层就 400。
                code: z.string().optional().describe("Invite code"),
            }),
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const code = (c.req.param("code") || "").trim().toUpperCase();
        if (!code) {
            return c.text("Invalid invite code", 400);
        }

        const result = await c.env.DB.prepare(
            `DELETE FROM invite_code WHERE code = ?`
        ).bind(code).run();

        return {
            success: true,
            data: Boolean(result.success),
        } as CommonResponse;
    }
}