import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";

/**
 * 管理员公告管理（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 4.2 / 4.4）
 *
 * 字段语义：
 * - force_popup：1 = 发布时强制弹窗（用户点已读后不再弹）
 * - published：1 = 已发布；0 = 草稿，用户侧看不到
 */

const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 5000;

type AnnouncementRow = {
    id: number;
    title: string;
    body: string;
    force_popup: number | null;
    published: number | null;
    published_at: string | null;
    created_by: string | null;
    created_at: string;
    updated_at: string;
};

const toView = (row: AnnouncementRow) => ({
    id: Number(row.id),
    title: row.title,
    body: row.body,
    forcePopup: Number(row.force_popup) === 1,
    published: Number(row.published) === 1,
    publishedAt: row.published_at,
    createdBy: row.created_by || "admin",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

const announcementViewSchema = z.object({
    id: z.number().int(),
    title: z.string(),
    body: z.string(),
    forcePopup: z.boolean(),
    published: z.boolean(),
    publishedAt: z.string().nullable(),
    createdBy: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
});

// GET /api/admin/announcement
export class AnnouncementListEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "List announcements (including drafts)",
        responses: {
            ...CommonSuccessfulResponse(z.array(announcementViewSchema)),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const result = await c.env.DB.prepare(
            `SELECT * FROM announcement ORDER BY id DESC LIMIT 200`
        ).all<AnnouncementRow>();

        return {
            success: true,
            data: (result.results || []).map(toView),
        } as CommonResponse;
    }
}

type AnnouncementBody = {
    id?: unknown;
    title?: unknown;
    body?: unknown;
    force_popup?: unknown;
    published?: unknown;
    published_at?: unknown;
};

// POST /api/admin/announcement — 带 id 则更新，不带则新建
export class AnnouncementUpsertEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Create or update an announcement",
        request: {
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            id: z.number().int().optional(),
                            title: z.string(),
                            body: z.string(),
                            force_popup: z.boolean().optional(),
                            published: z.boolean().optional(),
                            published_at: z.string().nullable().optional(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(announcementViewSchema),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const payload = await c.req.json<AnnouncementBody>().catch(() => ({} as AnnouncementBody));

        const title = typeof payload.title === "string" ? payload.title.trim() : "";
        const body = typeof payload.body === "string" ? payload.body.trim() : "";

        if (!title || title.length > MAX_TITLE_LENGTH) {
            return c.text(`title must be 1-${MAX_TITLE_LENGTH} chars`, 400);
        }
        if (!body || body.length > MAX_BODY_LENGTH) {
            return c.text(`body must be 1-${MAX_BODY_LENGTH} chars`, 400);
        }

        const forcePopup = payload.force_popup === true ? 1 : 0;
        const published = payload.published === false ? 0 : 1;

        // 发布时间：显式给了就用，没给就默认「现在」。
        // 注意：更新已有公告时若没给 published_at，保留原值而不是覆盖成现在——
        // 否则每次编辑都会把它顶到列表最前面，用户会以为又发了一条新的。
        let publishedAt: string | null = null;
        if (typeof payload.published_at === "string" && payload.published_at.trim()) {
            const parsedMs = Date.parse(payload.published_at.trim());
            if (!Number.isFinite(parsedMs)) {
                return c.text("published_at must be a valid date", 400);
            }
            publishedAt = new Date(parsedMs).toISOString();
        }

        const rawId = payload.id;
        const hasId = typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0;

        if (hasId) {
            const existing = await c.env.DB.prepare(
                `SELECT id, published_at FROM announcement WHERE id = ?`
            ).bind(rawId).first<{ id: number; published_at: string | null }>();

            if (!existing?.id) {
                return c.text("Announcement not found", 404);
            }

            const nextPublishedAt = publishedAt ?? existing.published_at ?? new Date().toISOString();

            await c.env.DB.prepare(
                `UPDATE announcement
                 SET title = ?, body = ?, force_popup = ?, published = ?,
                     published_at = ?, updated_at = datetime('now')
                 WHERE id = ?`
            ).bind(title, body, forcePopup, published, nextPublishedAt, rawId).run();
        } else {
            const insertPublishedAt = publishedAt ?? new Date().toISOString();

            await c.env.DB.prepare(
                `INSERT INTO announcement (title, body, force_popup, published, published_at, created_by)
                 VALUES (?, ?, ?, ?, ?, 'admin')`
            ).bind(title, body, forcePopup, published, insertPublishedAt).run();
        }

        // 回读真实那一行，不回内存推导——避免 updated_at 之类由库默认值填充的字段不准
        const code = hasId
            ? Number(rawId)
            : Number((await c.env.DB.prepare(
                `SELECT MAX(id) AS id FROM announcement`
            ).first<{ id: number | null }>())?.id || 0);

        const row = await c.env.DB.prepare(
            `SELECT * FROM announcement WHERE id = ?`
        ).bind(code).first<AnnouncementRow>();

        if (!row) {
            return c.text("Failed to upsert announcement", 500);
        }

        return {
            success: true,
            data: toView(row),
        } as CommonResponse;
    }
}

// DELETE /api/admin/announcement/:id
export class AnnouncementDeleteEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Delete an announcement",
        request: {
            params: z.object({
                id: z.string().describe("Announcement id"),
            }),
        },
        responses: {
            ...CommonSuccessfulResponse(z.boolean()),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const rawId = (c.req.param("id") || "").trim();
        if (!/^\d+$/.test(rawId)) {
            return c.text("Invalid announcement id", 400);
        }

        const announcementId = Number(rawId);

        // 已读记录一起删，避免留下孤儿行
        await c.env.DB.batch([
            c.env.DB.prepare(
                `DELETE FROM announcement_read WHERE announcement_id = ?`
            ).bind(announcementId),
            c.env.DB.prepare(
                `DELETE FROM announcement WHERE id = ?`
            ).bind(announcementId),
        ]);

        return {
            success: true,
            data: true,
        } as CommonResponse;
    }
}