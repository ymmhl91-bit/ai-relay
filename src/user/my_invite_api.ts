import { Context } from "hono";

import { getInviteRewardConfig } from "./invite_config";

/**
 * 用户侧邀请（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 4.1）
 *
 * 关键设计：
 * 1. 不提供删除。原因见契约 1.1：删除是免费的，用户可以「建码→小号注册→删码→再建」
 *    无限刷额度。既然堵不住，就不给删除入口。
 * 2. 同一时间只有一个，靠 invite_code.owner_user_id 的部分唯一索引保证，
 *    不靠「先查再插」——并发下会漏。
 * 3. 被邀请人邮箱必须打码，邀请者没有理由看到别人的完整邮箱。
 */

const INVITE_CODE_BYTES = 8;
const MAX_USES_LIMIT = 10000;
const MAX_NOTE_LENGTH = 100;
const MAX_CODE_ATTEMPTS = 8;

const toHex = (bytes: Uint8Array): string => Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

// 用户邀请码：16 位大写 hex。与管理员码同格式，便于用户抄写。
const generateInviteCode = (): string => {
    return toHex(crypto.getRandomValues(new Uint8Array(INVITE_CODE_BYTES))).toUpperCase();
};

// 邮箱打码：首字符 + *** + @域名。单字符本地部分就直接 ***。
const maskEmail = (email: unknown): string => {
    if (typeof email !== "string" || !email.includes("@")) {
        return "***";
    }

    const [local, domain] = email.split("@");
    if (!local || !domain) {
        return "***";
    }

    const visible = local.length >= 2 ? local.slice(0, 1) : "";
    return `${visible}***@${domain}`;
};

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401 | 404 | 409 | 500
) => {
    return c.json({ success: false, message }, status);
};

type MyInviteRow = {
    code: string;
    max_uses: number | null;
    used_count: number | null;
    expires_at: string | null;
    note: string | null;
    created_at: string;
};

type InviteTotalsRow = {
    inviter_total: number | null;
    invitee_total: number | null;
    total_count: number | null;
};

type InviteRecordRow = {
    invitee_email: string;
    reward_inviter: number | null;
    reward_invitee: number | null;
    created_at: string;
};

// GET /api/user/invite
export const getMyInvite = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    const [rules, codeRow, recordResult, recordTotals] = await Promise.all([
        // 规则要给用户看，所以每次读最新的（管理员改了立刻生效）
        getInviteRewardConfig(c),

        c.env.DB.prepare(
            `SELECT code, max_uses, used_count, expires_at, note, created_at
             FROM invite_code WHERE owner_user_id = ?`
        ).bind(currentUser.id).first<MyInviteRow>(),

        // 列表只给最近 200 条明细（前端也就展示这么多）
        c.env.DB.prepare(
            `SELECT invitee_email, reward_inviter, reward_invitee, created_at
             FROM invite_record
             WHERE inviter_user_id = ?
             ORDER BY created_at DESC
             LIMIT 200`
        ).bind(currentUser.id).all<InviteRecordRow>(),

        // 额度统计走全量 SUM，绝不能用上面那份被 LIMIT 200 截断的结果：
        // 邀请超过 200 人后 usedRaw 会偏小，剩余额度虚高，用户会以为还能发。
        c.env.DB.prepare(
            `SELECT
                COALESCE(SUM(reward_inviter), 0) AS inviter_total,
                COALESCE(SUM(reward_invitee), 0) AS invitee_total,
                COUNT(*) AS total_count
             FROM invite_record
             WHERE inviter_user_id = ?`
        ).bind(currentUser.id).first<InviteTotalsRow>(),
    ]);

    const invited = (recordResult.results || []).map((row) => ({
        // 红线：只给打码邮箱，不给 id / quota / password_hash
        email: maskEmail(row.invitee_email),
        rewardRaw: Math.max(0, Math.round(Number(row.reward_inviter) || 0)),
        createdAt: row.created_at,
    }));

    const totalRewardRaw = invited.reduce((sum, item) => sum + item.rewardRaw, 0);

    // 已发出的总额度 = 邀请者返利 + 被邀请人赠送。
    // 和注册时的校验口径保持一致，否则用户看到的「剩余」会和实际能用对不上。
    // 数据来自全量 SUM 查询（recordTotals），不是被 LIMIT 200 截断的明细。
    const inviterTotalRaw = Math.max(0, Math.round(Number(recordTotals?.inviter_total) || 0));
    const inviteeTotalRaw = Math.max(0, Math.round(Number(recordTotals?.invitee_total) || 0));
    const usedRaw = inviterTotalRaw + inviteeTotalRaw;
    const capRaw = rules.capRaw;
    const remainingRaw = capRaw > 0 ? Math.max(0, capRaw - usedRaw) : null;

    return c.json({
        success: true,
        data: {
            rules: {
                inviterRewardRaw: rules.inviterRewardRaw,
                inviteeRewardRaw: rules.newUserRewardRaw,
                // 让用户知道自己还剩多少，避免「邀请了一圈才发现超限」
                capRaw,
                usedRaw,
                remainingRaw,
            },
            code: codeRow
                ? {
                    code: codeRow.code,
                    maxUses: Math.max(0, Math.round(Number(codeRow.max_uses) || 0)),
                    usedCount: Math.max(0, Math.round(Number(codeRow.used_count) || 0)),
                    expiresAt: codeRow.expires_at,
                    note: codeRow.note || "",
                    createdAt: codeRow.created_at,
                }
                : null,
            invited,
            totalRewardRaw,
        },
    });
};

type CreateInviteBody = {
    max_uses?: unknown;
    expires_at?: unknown;
    note?: unknown;
};

// POST /api/user/invite — 创建我的邀请码（一人一个，不可重建）
export const createMyInvite = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    const body = await c.req.json<CreateInviteBody>().catch(() => ({} as CreateInviteBody));

    const existing = await c.env.DB.prepare(
        `SELECT code FROM invite_code WHERE owner_user_id = ?`
    ).bind(currentUser.id).first<{ code: string }>();

    if (existing?.code) {
        return fail(c, "你已经有一个邀请码了，每个账号只能有一个", 409);
    }

    let maxUses = 10;
    if (body.max_uses !== undefined && body.max_uses !== null) {
        const parsed = Number(body.max_uses);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_USES_LIMIT) {
            return fail(c, `可用次数需在 1 到 ${MAX_USES_LIMIT} 之间`, 400);
        }
        maxUses = parsed;
    }

    let expiresAt: string | null = null;
    if (typeof body.expires_at === "string" && body.expires_at.trim()) {
        const parsedMs = Date.parse(body.expires_at.trim());
        if (!Number.isFinite(parsedMs)) {
            return fail(c, "到期时间格式不正确", 400);
        }
        expiresAt = new Date(parsedMs).toISOString();
    }

    const note = typeof body.note === "string"
        ? body.note.trim().slice(0, MAX_NOTE_LENGTH)
        : "";

    // 生成一个没被占用的码。理论上碰撞概率极低，但仍然要检查——
    // 撞上已存在的码时 INSERT 会失败，这里直接重试而不是报错给用户。
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
        const code = generateInviteCode();

        try {
            const result = await c.env.DB.prepare(
                `INSERT INTO invite_code (code, created_by, max_uses, used_count, expires_at, note, owner_user_id)
                 VALUES (?1, 'user', ?2, 0, ?3, ?4, ?5)`
            ).bind(code, maxUses, expiresAt, note, currentUser.id).run();

            if (result.meta?.changes) {
                return c.json({
                    success: true,
                    data: {
                        code,
                        maxUses,
                        usedCount: 0,
                        expiresAt,
                        note,
                    },
                });
            }
        } catch (error) {
            // 唯一约束冲突有两种可能：
            //   a) 主键重复（码撞了）→ 重试
            //   b) owner_user_id 唯一索引（并发下已有码）→ 说明并发生成了两个
            const stillHasCode = await c.env.DB.prepare(
                `SELECT code FROM invite_code WHERE owner_user_id = ?`
            ).bind(currentUser.id).first<{ code: string }>();

            if (stillHasCode?.code) {
                return fail(c, "你已经有一个邀请码了，每个账号只能有一个", 409);
            }

            console.warn(`Invite code collision, retrying (attempt ${attempt + 1}):`, error);
        }
    }

    return fail(c, "生成邀请码失败，请稍后重试", 500);
};

// PATCH /api/user/invite — 改我的邀请码配置（不提供删除，见契约 1.1）
export const updateMyInvite = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    const body = await c.req.json<CreateInviteBody>().catch(() => ({} as CreateInviteBody));

    // 一并取出 used_count：下面校验 max_uses 不能低于已用次数
    const existing = await c.env.DB.prepare(
        `SELECT code, used_count FROM invite_code WHERE owner_user_id = ?`
    ).bind(currentUser.id).first<{ code: string; used_count: number | null }>();

    if (!existing?.code) {
        return fail(c, "你还没有邀请码", 404);
    }

    const assignments: string[] = [];
    const params: unknown[] = [];

    if (body.max_uses !== undefined && body.max_uses !== null) {
        const parsed = Number(body.max_uses);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_USES_LIMIT) {
            return fail(c, `可用次数需在 1 到 ${MAX_USES_LIMIT} 之间`, 400);
        }

        // 不能把可用次数调到比「已用次数」还小：
        // 那样码会立刻变成已用尽（静默失效），用户却以为自己只是收紧了一下。
        // 页面文案写的是「只能调大不能调小到已用以下」，后端必须真的拦住。
        const usedCount = Math.max(0, Math.trunc(Number(existing.used_count) || 0));
        if (parsed < usedCount) {
            return fail(c, `可用次数不能小于已使用的 ${usedCount} 次`, 400);
        }

        assignments.push("max_uses = ?");
        params.push(parsed);
    }

    if (body.expires_at !== undefined) {
        if (body.expires_at === null || body.expires_at === "") {
            assignments.push("expires_at = NULL");
        } else if (typeof body.expires_at === "string") {
            const parsedMs = Date.parse(body.expires_at.trim());
            if (!Number.isFinite(parsedMs)) {
                return fail(c, "到期时间格式不正确", 400);
            }
            assignments.push("expires_at = ?");
            params.push(new Date(parsedMs).toISOString());
        }
    }

    if (body.note !== undefined) {
        const note = typeof body.note === "string"
            ? body.note.trim().slice(0, MAX_NOTE_LENGTH)
            : "";
        assignments.push("note = ?");
        params.push(note);
    }

    if (assignments.length === 0) {
        return fail(c, "没有要修改的内容", 400);
    }

    assignments.push("updated_at = datetime('now')");
    params.push(existing.code);

    await c.env.DB.prepare(
        `UPDATE invite_code SET ${assignments.join(", ")} WHERE code = ?`
    ).bind(...params).run();

    return c.json({ success: true });
};