import { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import { generateSessionToken, hashSessionToken } from "./crypto";

/**
 * 用户体系 - 会话管理
 *
 * 会话令牌只以 SHA-256 摘要存库；浏览器侧用 HttpOnly Cookie 持有明文。
 */

export const SESSION_COOKIE_NAME = "relay_user_session";
export const SESSION_TTL_DAYS = 30;

const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
const LOCAL_DEV_HOSTNAMES = new Set(["0.0.0.0", "127.0.0.1", "::1", "localhost"]);

// 本地开发走 http，Secure 会导致 Cookie 无法写入，因此按实际协议判断
const isSecureCookieRequest = (c: Context<HonoCustomType>): boolean => {
    const requestUrl = new URL(c.req.url);
    return requestUrl.protocol === "https:" && !LOCAL_DEV_HOSTNAMES.has(requestUrl.hostname);
};

const buildCookieOptions = (c: Context<HonoCustomType>) => {
    return {
        httpOnly: true,
        sameSite: "Lax" as const,
        path: "/",
        secure: isSecureCookieRequest(c),
    };
};

// 创建会话：返回明文 token 与过期时间，库里只存摘要
export async function createUserSession(
    c: Context<HonoCustomType>,
    userId: string
): Promise<{ token: string; expiresAt: string }> {
    const token = generateSessionToken();
    const tokenHash = await hashSessionToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    await c.env.DB.prepare(
        `INSERT INTO user_session (token_hash, user_id, expires_at)
         VALUES (?, ?, ?)`
    ).bind(tokenHash, userId, expiresAt).run();

    return { token, expiresAt };
}

// 校验会话：必须同时满足「会话存在」「未过期」「用户 status === 'active'」
export async function validateUserSession(
    c: Context<HonoCustomType>,
    token: string
): Promise<UserRow | null> {
    if (!token) {
        return null;
    }

    const tokenHash = await hashSessionToken(token);
    const session = await c.env.DB.prepare(
        `SELECT token_hash, user_id, expires_at FROM user_session WHERE token_hash = ?`
    ).bind(tokenHash).first<Pick<UserSessionRow, "token_hash" | "user_id" | "expires_at">>();

    if (!session?.token_hash) {
        return null;
    }

    const expiresAtMs = Date.parse(session.expires_at);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
        // 过期会话顺手清理，避免表无限膨胀
        await deleteUserSession(c, token);
        return null;
    }

    const user = await c.env.DB.prepare(
        `SELECT * FROM users WHERE id = ?`
    ).bind(session.user_id).first<UserRow>();

    if (!user || user.status !== "active") {
        return null;
    }

    return user;
}

// 删除单个会话（登出）
export async function deleteUserSession(
    c: Context<HonoCustomType>,
    token: string
): Promise<void> {
    if (!token) {
        return;
    }

    const tokenHash = await hashSessionToken(token);
    await c.env.DB.prepare(
        `DELETE FROM user_session WHERE token_hash = ?`
    ).bind(tokenHash).run();
}

// 从请求 Cookie 中读取会话明文 token
export function getUserSessionTokenFromRequest(
    c: Context<HonoCustomType>
): string | null {
    return getCookie(c, SESSION_COOKIE_NAME) || null;
}

// 写入会话 Cookie
export function setUserSessionCookie(
    c: Context<HonoCustomType>,
    token: string,
    expiresAt: string
): void {
    setCookie(c, SESSION_COOKIE_NAME, token, {
        ...buildCookieOptions(c),
        expires: new Date(expiresAt),
        maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
    });
}

// 清除会话 Cookie
export function clearUserSessionCookie(c: Context<HonoCustomType>): void {
    deleteCookie(c, SESSION_COOKIE_NAME, buildCookieOptions(c));
}