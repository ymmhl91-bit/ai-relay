import { Context } from "hono";

import { hashPassword, verifyPassword } from "./crypto";
import {
    clearUserSessionCookie,
    createUserSession,
    deleteUserSession,
    getUserSessionTokenFromRequest,
    setUserSessionCookie,
} from "./session";
import { getInviteRewardConfig, getInviteUsage } from "./invite_config";

/**
 * 用户体系 - 注册 / 登录 / 登出 / 当前用户
 *
 * 所有身份信息只来自会话（Cookie），绝不从请求体或 URL 参数读取。
 *
 * v3 变更（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 第 3 节）：
 * - 新用户默认额度改为 0
 * - 赠送额度按邀请码来源解析：管理员码用 signup_bonus，用户码用全局配置
 * - 走用户码注册时给邀请者发返利，并落一条 invite_record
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
 * v3 起改为 0：不再有任何「注册即送」。
 * 所有额度只能来自三处：邀请码赠送、邀请返利、兑换码。
 *
 * 换算：花费 = token 数 × 单价 × 1000（BILLING_RAW_SCALE / LEGACY_BILLING_SCALE）。
 * 0 表示不能用任何付费模型；-1 表示无限。
 */
export const DEFAULT_NEW_USER_QUOTA = 0;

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

type InviteRow = {
    code: string;
    max_uses: number | null;
    used_count: number | null;
    expires_at: string | null;
    owner_user_id: string | null;
    signup_bonus: number | null;
};

// 邀请码的有效性条件：名额未用尽 + 未过期。INSERT / UPDATE 共用同一份 SQL 片段，
// 保证两处判断完全一致（否则可能出现「用户建了但计数没加」）。
const INVITE_GUARD = `
    used_count < max_uses
    AND (expires_at IS NULL OR expires_at = '' OR julianday(expires_at) > julianday('now'))
`;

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
        `SELECT code, max_uses, used_count, expires_at, owner_user_id, signup_bonus
         FROM invite_code WHERE code = ?`
    ).bind(inviteCode).first<InviteRow>();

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

    // ===== 解析邀请码归属（契约 1.2 / 2.3）=====
    const inviterUserId = invite.owner_user_id || null;
    const isUserInvite = Boolean(inviterUserId);

    // 管理员码：赠送额度用码上配置，缺省 0；用户码：用全局配置
    const rewardConfig = await getInviteRewardConfig(c);

    let newUserQuota = 0;
    let inviterReward = 0;

    if (isUserInvite) {
        // 用户码：查邀请者状态，并禁止自邀请
        const inviter = await c.env.DB.prepare(
            `SELECT id, email, status FROM users WHERE id = ?`
        ).bind(inviterUserId).first<{ id: string; email: string; status: string }>();

        if (!inviter) {
            // 邀请者账号已不存在：邀请码失效，按无效处理
            return fail(c, "邀请码无效或已用尽", 400);
        }

        if (inviter.email.trim().toLowerCase() === email) {
            return fail(c, "不能使用自己的邀请码注册", 400);
        }

        newUserQuota = rewardConfig.newUserRewardRaw;
        // 邀请者被停用则不发返利（防止「先刷一批再被封」）
        inviterReward = inviter.status === "active" ? rewardConfig.inviterRewardRaw : 0;
    } else {
        // 管理员码：只按码上配置赠送，不发邀请返利
        newUserQuota = typeof invite.signup_bonus === "number" && invite.signup_bonus >= 0
            ? Math.round(invite.signup_bonus)
            : 0;
        inviterReward = 0;
    }

    // ===== 累计上限校验（INVITE_REWARD_CAP_CONTRACT.md 第 2 节）=====
    //
    // 只约束普通用户码。管理员码的额度本来就由管理员自己掌握，
    // 给他的码设限是自欺欺人。
    //
    // 计量对象是「邀请者返利 + 被邀请人赠送」的合计，不是只算邀请者那 1.5 元。
    // 只算邀请者的话，小号各自拿到的 5 元照发，注册小号这条路一分没堵住。
    if (isUserInvite && rewardConfig.capRaw > 0) {
        const usage = await getInviteUsage(c, inviteCode);
        const remaining = rewardConfig.capRaw - usage.totalRaw;

        // 连被邀请人的份额都不够：直接拒绝注册。
        // 让他注册成功却拿不到承诺的额度，事后无法解释清楚，比拒绝更糟。
        if (remaining < newUserQuota) {
            return fail(c, "该邀请码的赠送额度已用完", 400);
        }

        // 剩余额度够付被邀请人，但可能不够付邀请者：截断邀请者份额。
        // 被邀请人优先——那是注册这一刻对新人做出的承诺。
        const inviterBudget = remaining - newUserQuota;
        if (inviterReward > inviterBudget) {
            inviterReward = Math.max(0, Math.floor(inviterBudget));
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

    // 第一个 batch：建用户 + 核销邀请名额。
    // 插入语句自带邀请码有效性条件，条件不成立则不插入；邮箱冲突会抛错并整体回滚。
    let insertChanges = 0;
    try {
        const [insertResult] = await c.env.DB.batch([
            c.env.DB.prepare(
                `INSERT INTO users (
                    id, email, display_name, password_hash, role, status, quota_total, invite_code
                 )
                 SELECT ?1, ?2, ?3, ?4, 'user', 'active', ?6, ?5
                 WHERE EXISTS (
                     SELECT 1 FROM invite_code WHERE code = ?5 AND ${INVITE_GUARD}
                 )`
            ).bind(userId, email, displayName, passwordHash, inviteCode, newUserQuota),
            c.env.DB.prepare(
                `UPDATE invite_code
                 SET used_count = used_count + 1, updated_at = datetime('now')
                 WHERE code = ?1 AND ${INVITE_GUARD}`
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

    // ===== 第二个 batch：发返利 + 落邀请记录 =====
    //
    // 为什么必须拆成两个 batch：D1 batch 内的语句互相看不到 meta.changes，
    // 没法在同一个 batch 里用「上一条是否插入成功」作为后续语句的条件。
    //
    // 代价：极小概率下第二段失败会出现「用户注册成功但邀请者没拿到奖励」。
    // 这个降级方向是有意选的——宁可少给邀请者 1.5 元，
    // 也不能出现「用户没注册成功却把奖励发了」。
    if (isUserInvite && inviterUserId) {
        try {
            const statements = [];

            if (inviterReward > 0) {
                statements.push(
                    c.env.DB.prepare(
                        `UPDATE users
                         SET quota_total = quota_total + ?, updated_at = datetime('now')
                         WHERE id = ? AND quota_total != -1`
                    ).bind(inviterReward, inviterUserId)
                );
            }

            // invitee_user_id 唯一索引是第二道防重放
            statements.push(
                c.env.DB.prepare(
                    `INSERT OR IGNORE INTO invite_record (
                        invite_code, inviter_user_id, invitee_user_id, invitee_email,
                        reward_inviter, reward_invitee
                     ) VALUES (?, ?, ?, ?, ?, ?)`
                ).bind(
                    inviteCode, inviterUserId, userId, email,
                    inviterReward, newUserQuota
                )
            );

            await c.env.DB.batch(statements);
        } catch (error) {
            // 返利失败不影响用户已注册的事实，只在日志里留痕
            console.error("Failed to grant invite reward (user registered):", error);
        }
    }

    return c.json({
        success: true,
        data: {
            id: userId,
            email,
            displayName,
            quotaTotal: newUserQuota,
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