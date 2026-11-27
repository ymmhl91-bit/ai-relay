import { MiddlewareHandler } from "hono";

import { getUserSessionTokenFromRequest, validateUserSession } from "./session";

/**
 * 用户体系 - 鉴权中间件
 *
 * 会话只从 Cookie 读取，绝不接受请求体或 URL 参数声明的身份。
 */

// type.d.ts 由阶段 1 负责，这里不改它；用 Hono 官方的 ContextVariableMap 增强
// 达到与「HonoCustomType.Variables 里加 currentUser: UserRow」等价的效果。
declare module "hono" {
    interface ContextVariableMap {
        currentUser: UserRow;
    }
}

const UNAUTHORIZED_MESSAGE = "未登录或会话已过期";
const FORBIDDEN_MESSAGE = "需要管理员权限";

// 从请求取会话，校验通过后把用户挂到 c.set('currentUser', user)
export const userAuthMiddleware: MiddlewareHandler<HonoCustomType> = async (c, next) => {
    const token = getUserSessionTokenFromRequest(c);

    if (!token) {
        return c.json({ success: false, message: UNAUTHORIZED_MESSAGE }, 401);
    }

    const user = await validateUserSession(c, token);
    if (!user) {
        return c.json({ success: false, message: UNAUTHORIZED_MESSAGE }, 401);
    }

    c.set("currentUser", user);
    await next();
};

// 管理员校验：仅当 currentUser.role === 'admin' 才放行
export const requireAdminMiddleware: MiddlewareHandler<HonoCustomType> = async (c, next) => {
    const currentUser = c.get("currentUser");

    if (!currentUser) {
        return c.json({ success: false, message: UNAUTHORIZED_MESSAGE }, 401);
    }

    if (currentUser.role !== "admin") {
        return c.json({ success: false, message: FORBIDDEN_MESSAGE }, 403);
    }

    await next();
};