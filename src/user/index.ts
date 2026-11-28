import { Hono } from "hono";

import db from "../db";
import { registerEndpoint, loginEndpoint, logoutEndpoint, meEndpoint } from "./auth_api";
import { userAuthMiddleware } from "./middleware";
import { createMyToken, deleteMyToken, listMyTokens, myUsage } from "./token_api";
import { myDashboard } from "./dashboard_api";
import { listPublicModels } from "./models_api";
import { redeemCode } from "./redeem_api";
import { changePassword } from "./account_api";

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
userApi.delete("/token/:id", userAuthMiddleware, deleteMyToken);
userApi.get("/usage", userAuthMiddleware, myUsage);

// v2 新增（USER_FRONTEND_V2_CONTRACT.md 第 3 节）
// 仪表盘：三维度用量
userApi.get("/dashboard", userAuthMiddleware, myDashboard);
// 模型广场：按供应商分类展示模型与价格（不含任何 api_key）
userApi.get("/models", userAuthMiddleware, listPublicModels);
// 兑换码：原子核销 + 额度同步
userApi.post("/redeem", userAuthMiddleware, redeemCode);
// 账号设置：改密码，成功后清空全部会话
userApi.post("/password", userAuthMiddleware, changePassword);