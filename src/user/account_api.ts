import { Context } from "hono";

import { hashPassword, verifyPassword } from "./crypto";
import { clearUserSessionCookie } from "./session";

/**
 * 用户侧账号设置（见 USER_FRONTEND_V2_CONTRACT.md 3.4）
 *
 * 只做「改密码」。邮箱与显示名要走管理员审批，不在这里开放——
 * 让用户自己改邮箱等于把「邀请码换来的账号」变成可以随意换身份的账号。
 *
 * 安全底线：
 * 1. 旧密码必须校验，恒定时间比较（verifyPassword 内部已做）。
 * 2. 新密码 8~128 字符，与管理员重置密码的规则一致。
 * 3. 成功后删除该用户全部会话（含当前），前端必须重新登录。
 *    「保留当前会话」会让旧会话继续可用，等于改密码没生效。
 */

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401
) => {
    return c.json({ success: false, message }, status);
};

type ChangePasswordBody = {
    currentPassword?: unknown;
    newPassword?: unknown;
};

// POST /api/user/password
export const changePassword = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    let body: ChangePasswordBody;
    try {
        body = await c.req.json<ChangePasswordBody>();
    } catch {
        return fail(c, "请求体不是合法的 JSON", 400);
    }

    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";

    if (!currentPassword) {
        return fail(c, "请输入当前密码", 400);
    }

    if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
        return fail(c, `新密码长度需在 ${MIN_PASSWORD_LENGTH} 到 ${MAX_PASSWORD_LENGTH} 个字符之间`, 400);
    }

    if (newPassword === currentPassword) {
        return fail(c, "新密码不能与当前密码相同", 400);
    }

    // password_hash 只在会话用户对象里（validateUserSession 用 SELECT * 取回）
    const storedHash = currentUser.password_hash;
    const passwordOk = await verifyPassword(currentPassword, storedHash);
    if (!passwordOk) {
        return fail(c, "当前密码不正确", 400);
    }

    const newHash = await hashPassword(newPassword);

    // 改密码 + 清全部会话放在同一个 batch（D1 batch 是事务），
    // 避免出现「密码已换但旧会话仍有效」
    await c.env.DB.batch([
        c.env.DB.prepare(
            `UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`
        ).bind(newHash, currentUser.id),
        c.env.DB.prepare(
            `DELETE FROM user_session WHERE user_id = ?`
        ).bind(currentUser.id),
    ]);

    // 清掉浏览器上的 Cookie，否则下次请求带着一个已失效的 token 会得到 401
    clearUserSessionCookie(c);

    return c.json({
        success: true,
        message: "密码已更新，请重新登录",
    });
};