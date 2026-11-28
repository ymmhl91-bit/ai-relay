import { Context } from "hono";

/**
 * 用户侧公告（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 4.3 / 4.4）
 *
 * 只返回已发布且已到发布时间的公告，并带上当前用户的已读状态。
 * 弹窗判定放前端，但规则写在契约里：forcePopup && !read，按 id 升序逐条弹。
 */

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401 | 404
) => {
    return c.json({ success: false, message }, status);
};

type AnnouncementRow = {
    id: number;
    title: string;
    body: string;
    force_popup: number | null;
    published_at: string | null;
    created_at: string;
    read_at: string | null;
};

// GET /api/user/announcement
export const listMyAnnouncements = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    // 一次 LEFT JOIN 出已读状态，避免 N+1
    const result = await c.env.DB.prepare(
        `SELECT a.id, a.title, a.body, a.force_popup, a.published_at, a.created_at,
                r.read_at
         FROM announcement a
         LEFT JOIN announcement_read r
            ON r.announcement_id = a.id AND r.user_id = ?
         WHERE a.published = 1
           AND (a.published_at IS NULL OR a.published_at = '' OR julianday(a.published_at) <= julianday('now'))
         ORDER BY a.id DESC
         LIMIT 100`
    ).bind(currentUser.id).all<AnnouncementRow>();

    const items = (result.results || []).map((row) => ({
        id: Number(row.id),
        title: row.title,
        body: row.body,
        forcePopup: Number(row.force_popup) === 1,
        publishedAt: row.published_at || row.created_at,
        read: Boolean(row.read_at),
    }));

    return c.json({
        success: true,
        data: { items },
    });
};

// POST /api/user/announcement/:id/read
export const markAnnouncementRead = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    const rawId = (c.req.param("id") || "").trim();
    if (!/^\d+$/.test(rawId)) {
        return fail(c, "无效的公告编号", 400);
    }

    const announcementId = Number(rawId);
    if (!Number.isSafeInteger(announcementId) || announcementId <= 0) {
        return fail(c, "无效的公告编号", 400);
    }

    const exists = await c.env.DB.prepare(
        `SELECT id FROM announcement WHERE id = ? AND published = 1`
    ).bind(announcementId).first<{ id: number }>();

    if (!exists?.id) {
        return fail(c, "公告不存在", 404);
    }

    // 主键 (announcement_id, user_id) 天然去重，重复标记不报错
    await c.env.DB.prepare(
        `INSERT OR IGNORE INTO announcement_read (announcement_id, user_id)
         VALUES (?, ?)`
    ).bind(announcementId, currentUser.id).run();

    return c.json({ success: true });
};