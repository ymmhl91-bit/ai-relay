import { Hono } from "hono";
import type { Context } from "hono";

import db from "../db";
import { registerEndpoint, loginEndpoint, logoutEndpoint, meEndpoint } from "./auth_api";
import { userAuthMiddleware } from "./middleware";
import { createMyToken, deleteMyToken, listMyTokens, myUsage } from "./token_api";
import { myDashboard } from "./dashboard_api";
import { listPublicModels } from "./models_api";
import { redeemCode } from "./redeem_api";
import { changePassword } from "./account_api";
import { getMyInvite, createMyInvite, updateMyInvite } from "./my_invite_api";
import { listMyAnnouncements, markAnnouncementRead } from "./announcement_api";
import { ensureInviteCodeColumns } from "./invite_config";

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

// 邀请相关接口依赖 v3 新增的两列，进入前先确保列已存在。
// 用 promise 缓存避免并发请求重复 ALTER（D1 重复 ADD COLUMN 会报错）。
//
// 为什么要把 /register 和 /invite 都挂上：
// - /register 要读 owner_user_id 与 signup_bonus，列不存在时 SELECT 直接报错
// - /invite 读写自己那行，同样依赖两列
// 缺失任一入口，线上老库第一次用到就会 500。
let inviteColumnsPromise: Promise<void> | null = null;

const ensureInviteColumnsOnce = async (c: Context<HonoCustomType>): Promise<void> => {
    if (!inviteColumnsPromise) {
        inviteColumnsPromise = ensureInviteCodeColumns(c).catch((error) => {
            inviteColumnsPromise = null;
            throw error;
        });
    }

    await inviteColumnsPromise;
};

for (const path of ["/invite", "/register"]) {
    userApi.use(path, async (c, next) => {
        await ensureInviteColumnsOnce(c as unknown as Context<HonoCustomType>);
        await next();
    });
}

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

// v3 新增（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 第 4 节）
// 我的邀请码：一人一个，不提供删除（见契约 1.1）
userApi.get("/invite", userAuthMiddleware, getMyInvite);
userApi.post("/invite", userAuthMiddleware, createMyInvite);
userApi.patch("/invite", userAuthMiddleware, updateMyInvite);
// 公告：已发布列表 + 已读标记
userApi.get("/announcement", userAuthMiddleware, listMyAnnouncements);
userApi.post("/announcement/:id/read", userAuthMiddleware, markAnnouncementRead);