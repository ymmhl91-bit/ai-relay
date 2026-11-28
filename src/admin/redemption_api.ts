import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";

/**
 * 管理员兑换码接口（USER_FRONTEND_V2_CONTRACT.md 第 4 节）
 *
 * 兑换码规则：`RD-` + 16 位大写 hex，长度 19。
 * 与邀请码一样大小写敏感（用户侧不做 toUpperCase），因此这里统一生成大写，
 * 手动指定时也只允许大写字母、数字与短横线。
 *
 * 金额单位是「原始计费单位」（1 元 = 1e9）。
 * 管理端输入用元，接口内换算，避免管理员手动算九位数。
 */

const REDEEM_CODE_BYTES = 8;
const MAX_USES_LIMIT = 100000;
const MAX_NOTE_LENGTH = 200;
const MAX_AMOUNT_YUAN = 1_000_000;
const RAW_UNITS_PER_YUAN = 1e9;

// 生成 RD-XXXXXXXX 形式的兑换码（全大写，方便抄写又不至于与邀请码混淆）
const generateRedeemCode = (): string => {
    const bytes = crypto.getRandomValues(new Uint8Array(REDEEM_CODE_BYTES));
    const hex = Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
    return `RD-${hex}`;
};

// 只允许大写字母、数字与短横线：小写会被用户侧当成「不存在」，不如直接拒绝
const CODE_PATTERN = /^[A-Z0-9-]{4,64}$/;

type RedemptionRow = {
    code: string;
    amount: number;
    max_uses: number;
    used_count: number;
    expires_at: string | null;
    note: string;
    created_by: string;
    created_at: string;
    updated_at: string;
};

const toRedeemView = (row: RedemptionRow) => ({
    code: row.code,
    // 同时给原始单位与元，前端不必自己换算
    amountRaw: Math.max(0, Math.round(Number(row.amount) || 0)),
    amountYuan: Math.max(0, Math.round(Number(row.amount) || 0)) / RAW_UNITS_PER_YUAN,
    maxUses: Math.max(0, Math.round(Number(row.max_uses) || 0)),
    usedCount: Math.max(0, Math.round(Number(row.used_count) || 0)),
    expiresAt: row.expires_at,
    note: row.note || "",
    createdBy: row.created_by || "system",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

// GET /api/admin/redemption — 兑换码列表
export class RedemptionListEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "List redemption codes",
        responses: {
            ...CommonSuccessfulResponse(z.array(z.object({
                code: z.string(),
                amountRaw: z.number().int(),
                amountYuan: z.number(),
                maxUses: z.number().int(),
                usedCount: z.number().int(),
                expiresAt: z.string().nullable(),
                note: z.string(),
                createdBy: z.string(),
                createdAt: z.string(),
                updatedAt: z.string(),
            }))),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const result = await c.env.DB.prepare(
            `SELECT * FROM redemption_code ORDER BY created_at DESC`
        ).all<RedemptionRow>();

        return {
            success: true,
            data: (result.results || []).map(toRedeemView),
        } as CommonResponse;
    }
}

type RedemptionUpsertBody = {
    amount_yuan?: unknown;
    max_uses?: unknown;
    expires_at?: unknown;
    note?: unknown;
    code?: unknown;
};

// POST /api/admin/redemption — 新建兑换码（也支持指定 code 更新）
export class RedemptionUpsertEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Create a redemption code",
        request: {
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            amount_yuan: z.number().positive(),
                            max_uses: z.number().int().positive().optional(),
                            expires_at: z.string().nullable().optional(),
                            note: z.string().optional(),
                            code: z.string().optional(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(z.object({
                code: z.string(),
                amountRaw: z.number().int(),
                amountYuan: z.number(),
                maxUses: z.number().int(),
                usedCount: z.number().int(),
                expiresAt: z.string().nullable(),
                note: z.string(),
                createdBy: z.string(),
                createdAt: z.string(),
                updatedAt: z.string(),
            })),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const body = await c.req.json<RedemptionUpsertBody>().catch(() => ({} as RedemptionUpsertBody));

        // 金额：接口收「元」，落库转原始单位
        const amountYuan = Number(body.amount_yuan);
        if (!Number.isFinite(amountYuan) || amountYuan <= 0 || amountYuan > MAX_AMOUNT_YUAN) {
            return c.text(`amount_yuan must be between 0 and ${MAX_AMOUNT_YUAN}`, 400);
        }
        const amountRaw = Math.round(amountYuan * RAW_UNITS_PER_YUAN);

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

        const rawCode = typeof body.code === "string" ? body.code.trim() : "";
        const code = rawCode || generateRedeemCode();

        if (!CODE_PATTERN.test(code)) {
            return c.text("code must be 4-64 chars of A-Z, 0-9, or dash", 400);
        }

        // 已存在的码：保留 used_count 与 created_at，只更新可配置字段
        await c.env.DB.prepare(
            `INSERT INTO redemption_code (code, amount, max_uses, used_count, expires_at, note, created_by)
             VALUES (?1, ?2, ?3, 0, ?4, ?5, 'admin')
             ON CONFLICT(code) DO UPDATE SET
                amount = excluded.amount,
                max_uses = excluded.max_uses,
                expires_at = excluded.expires_at,
                note = excluded.note,
                updated_at = datetime('now')`
        ).bind(code, amountRaw, maxUses, expiresAt, note).run();

        const row = await c.env.DB.prepare(
            `SELECT * FROM redemption_code WHERE code = ?`
        ).bind(code).first<RedemptionRow>();

        if (!row) {
            return c.text("Failed to upsert redemption code", 500);
        }

        return {
            success: true,
            data: toRedeemView(row),
        } as CommonResponse;
    }
}

// DELETE /api/admin/redemption/:code — 删除兑换码
export class RedemptionDeleteEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Delete a redemption code",
        request: {
            params: z.object({
                code: z.string().describe("Redemption code"),
            }),
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        // 大小写敏感：与用户侧兑换一致，不做 toUpperCase
        const code = (c.req.param("code") || "").trim();
        if (!code) {
            return c.text("Invalid redemption code", 400);
        }

        const result = await c.env.DB.prepare(
            `DELETE FROM redemption_code WHERE code = ?`
        ).bind(code).run();

        return {
            success: true,
            data: Boolean(result.success),
        } as CommonResponse;
    }
}