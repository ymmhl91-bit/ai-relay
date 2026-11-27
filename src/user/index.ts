import { Hono } from "hono";

import db from "../db";
import { registerEndpoint, loginEndpoint, logoutEndpoint, meEndpoint } from "./auth_api";
import { userAuthMiddleware } from "./middleware";
import { createMyToken, deleteMyToken, listMyTokens, myUsage } from "./token_api";

/**
 * 用户侧接口聚合：挂载在 /api/user
 */

export const userApi = new Hono<HonoCustomType>();

// 用户接口同样依赖数据库表，先确保 schema 就绪
userApi.use("*", async (c, next) => {
    await db.ensureReady(c);
    await next();
});

userApi.post("/register", registerEndpoint);
userApi.post("/login", loginEndpoint);
userApi.post("/logout", logoutEndpoint);
userApi.get("/me", userAuthMiddleware, meEndpoint);

// 用户管理自己的 API Key：全部要求登录，归属一律取自会话
userApi.get("/token", userAuthMiddleware, listMyTokens);
userApi.post("/token", userAuthMiddleware, createMyToken);
userApi.delete("/token/:key", userAuthMiddleware, deleteMyToken);
userApi.get("/usage", userAuthMiddleware, myUsage);
