import { Context } from "hono";

import { hashPassword, verifyPassword } from "./crypto";
import {
    clearUserSessionCookie,
    createUserSession,
    deleteUserSession,
    getUserSessionTokenFromRequest,
    setUserSessionCookie,
} from "./session";

/**
 * 用户体系 - 注册 / 登录 / 登出 / 当前用户
 *
 * 所有身份信息只来自会话（Cookie），绝不从请求体或 URL 参数读取。
 */

// 简单的邮箱格式校验，够用即可，不做 RFC 全量匹配
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_DISPLAY_NAME_LENGTH = 32;
const MAX_EMAIL_LENGTH = 254;

/**
 * 新用户默认额度（原始计费单位）
 *
 * 换算：花费 = token 数 × 单价 × (BILLING_RAW_SCALE / LEGACY_BILLING_SCALE)
 * 即 token 数 × 单价 × 1000。
 * 定价按「每 M token 的人民币 × 1000」写入原始单位，例如 0.18 元/M → 180。
 *
 * 当前取值 5_000_000_000 对应 5 元额度：
 *   - 全输入（sol 0.18 元/M）：约 27,777,777 token
 *   - 全输出（sol 4 元/M）：约 1,250,000 token
 *   - 输入输出 9:1 混合：约 2,000,000 token
 *
 * 0 表示完全不能用，-1 表示无限（见 ApiTokenData.total_quota 的约定）。
 */
export const DEFAULT_NEW_USER_QUOTA = 5_000_000_000;

// 对外返回的用户对象：绝不包含 password_hash
const toPublicUser = (user: UserRow) => {
    return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        status: user.status,
        quotaTotal: user.quota_total,
        createdAt: user.created_at,
    };
};

const fail = (c: Context<HonoCustomType>, message: string, status: 400 | 401 | 403 | 409 | 500) => {
    return c.json({ success: false, message }, status);
};

const normalizeEmail = (value: unknown): string => {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
};

type RegisterBody = {
    email?: unknown;
    password?: unknown;
    inviteCode?: unknown;
    displayName?: unknown;
};

// 注册：邀请码 + 邮箱 + 密码，成功后不自动登录
export const registerEndpoint = async (c: Context<HonoCustomType>) => {
    let body: RegisterBody;
    try {
        body = await c.req.json<RegisterBody>();
    } catch {
        return fail(c, "请求体不是合法的 JSON", 400);
    }

    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    const inviteCode = typeof body.inviteCode === "string" ? body.inviteCode.trim() : "";
    const displayNameRaw = typeof body.displayName === "string" ? body.displayName.trim() : "";

    if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
        return fail(c, "邮箱格式不正确", 400);
    }

    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        return fail(c, `密码长度需在 ${MIN_PASSWORD_LENGTH} 到 ${MAX_PASSWORD_LENGTH} 位之间`, 400);
    }

    if (!inviteCode) {
        return fail(c, "请填写邀请码", 400);
    }

    if (displayNameRaw.length > MAX_DISPLAY_NAME_LENGTH) {
        return fail(c, `昵称不能超过 ${MAX_DISPLAY_NAME_LENGTH} 个字符`, 400);
    }

    // 邀请码先做一次可读性校验，减少无谓的哈希计算
    const invite = await c.env.DB.prepare(
        `SELECT code, max_uses, used_count, expires_at FROM invite_code WHERE code = ?`
    ).bind(inviteCode).first<Pick<InviteCodeRow, "code" | "max_uses" | "used_count" | "expires_at">>();

    if (!invite) {
        return fail(c, "邀请码无效或已用尽", 400);
    }

    if ((invite.used_count || 0) >= (invite.max_uses || 0)) {
        return fail(c, "邀请码无效或已用尽", 400);
    }

    if (invite.expires_at) {
        const expiresAtMs = Date.parse(invite.expires_at);
        if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
            return fail(c, "邀请码无效或已用尽", 400);
        }
    }

    const existing = await c.env.DB.prepare(
        `SELECT id FROM users WHERE email = ?`
    ).bind(email).first<{ id: string }>();

    if (existing?.id) {
        return fail(c, "该邮箱已注册", 409);
    }

    const passwordHash = await hashPassword(password);
    const userId = crypto.randomUUID();
    const displayName = displayNameRaw || email.split("@")[0];

    // 用户插入与邀请码计数放在同一个 batch（D1 batch 是事务）：
    // 插入语句自带邀请码有效性条件，条件不成立则不插入；邮箱冲突会抛错并整体回滚。
    const inviteGuard = `
        used_count < max_uses
        AND (expires_at IS NULL OR expires_at = '' OR julianday(expires_at) > julianday('now'))
    `;

    let insertChanges = 0;
    try {
        const [insertResult] = await c.env.DB.batch([
            c.env.DB.prepare(
                `INSERT INTO users (
                    id, email, display_name, password_hash, role, status, quota_total, invite_code
                 )
                 SELECT ?1, ?2, ?3, ?4, 'user', 'active', ?6, ?5
                 WHERE EXISTS (
                     SELECT 1 FROM invite_code WHERE code = ?5 AND ${inviteGuard}
                 )`
            ).bind(userId, email, displayName, passwordHash, inviteCode, DEFAULT_NEW_USER_QUOTA),
            c.env.DB.prepare(
                `UPDATE invite_code
                 SET used_count = used_count + 1, updated_at = datetime('now')
                 WHERE code = ?1 AND ${inviteGuard}`
            ).bind(inviteCode),
        ]);

        insertChanges = insertResult?.meta?.changes || 0;
    } catch (error) {
        console.error("Failed to register user:", error);
        // 邮箱唯一索引冲突在并发下仍可能发生
        return fail(c, "该邮箱已注册", 409);
    }

    if (insertChanges === 0) {
        return fail(c, "邀请码无效或已用尽", 400);
    }

    return c.json({
        success: true,
        data: {
            id: userId,
            email,
            displayName,
            quotaTotal: DEFAULT_NEW_USER_QUOTA,
        },
    });
};

type LoginBody = {
    email?: unknown;
    password?: unknown;
};

// 登录：校验通过后创建会话并下发 Cookie
export const loginEndpoint = async (c: Context<HonoCustomType>) => {
    let body: LoginBody;
    try {
        body = await c.req.json<LoginBody>();
    } catch {
        return fail(c, "请求体不是合法的 JSON", 400);
    }

    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";

    if (!email || !password) {
        return fail(c, "请填写邮箱和密码", 400);
    }

    const user = await c.env.DB.prepare(
        `SELECT * FROM users WHERE email = ?`
    ).bind(email).first<UserRow>();

    // 账号不存在与密码错误返回同一句话，避免枚举邮箱
    if (!user || !user.password_hash) {
        return fail(c, "邮箱或密码错误", 401);
    }

    const passwordMatched = await verifyPassword(password, user.password_hash);
    if (!passwordMatched) {
        return fail(c, "邮箱或密码错误", 401);
    }

    if (user.status !== "active") {
        return fail(c, "账号已被停用，请联系管理员", 403);
    }

    const { token, expiresAt } = await createUserSession(c, user.id);
    setUserSessionCookie(c, token, expiresAt);

    return c.json({
        success: true,
        data: {
            id: user.id,
            email: user.email,
            role: user.role,
            quotaTotal: user.quota_total,
        },
    });
};

// 登出：销毁会话并清除 Cookie，未登录也返回成功
export const logoutEndpoint = async (c: Context<HonoCustomType>) => {
    const token = getUserSessionTokenFromRequest(c);

    if (token) {
        await deleteUserSession(c, token);
    }

    clearUserSessionCookie(c);

    return c.json({ success: true });
};

// 当前用户：必须挂在 userAuthMiddleware 之后
export const meEndpoint = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");

    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    return c.json({
        success: true,
        data: toPublicUser(currentUser),
    });
};