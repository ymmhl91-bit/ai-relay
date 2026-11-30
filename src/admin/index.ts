import { Hono } from "hono"
import { fromHono } from 'chanfana';
import { DBInitializeEndpoint } from "./db_api"
import db from "../db"
import {
    ChannelGetEndpoint, ChannelUpsertEndpoint, ChannelDeleteEndpoint, ChannelFetchModelsEndpoint
} from "./channel_api"
import {
    TokenListEndpoint, TokenUpsertEndpoint, TokenDeleteEndpoint, TokenResetUsageEndpoint
} from "./token_api"
import {
    PricingGetEndpoint, PricingUpdateEndpoint
} from "./pricing_api"
import {
    BillingConfigGetEndpoint, BillingConfigUpdateEndpoint
} from "./billing_api"
import {
    SystemConfigGetEndpoint,
    SystemConfigUpdateEndpoint,
    TelegramTestMessageEndpoint,
} from "./system_api"
import {
    AdminLoginStartEndpoint,
    AdminLoginVerifyEndpoint,
    AdminLogoutEndpoint,
} from "./auth_api"
import {
    AnalyticsOverviewEndpoint,
    AnalyticsTrendEndpoint,
    AnalyticsBreakdownEndpoint,
    AnalyticsEventsEndpoint,
    UsageLogSearchEndpoint,
} from "./analytics_api"
import {
    InviteListEndpoint,
    InviteUpsertEndpoint,
    InviteDeleteEndpoint,
} from "./invite_api"
import {
    RedemptionListEndpoint,
    RedemptionUpsertEndpoint,
    RedemptionDeleteEndpoint,
} from "./redemption_api"
import {
    InviteRewardGetEndpoint,
    InviteRewardUpdateEndpoint,
} from "./invite_reward_api"
import {
    AnnouncementListEndpoint,
    AnnouncementUpsertEndpoint,
    AnnouncementDeleteEndpoint,
} from "./announcement_api"
import {
    AdminUserListEndpoint,
    AdminUserUpdateEndpoint,
    AdminUserPasswordEndpoint,
    AdminUserDeleteEndpoint,
} from "./user_admin_api"
import {
    AdminLogListEndpoint,
    AdminLogStatsEndpoint,
    AdminLogDeleteEndpoint,
    AdminLogRetentionGetEndpoint,
    AdminLogRetentionUpdateEndpoint,
} from "./log_api"
import { getSystemConfig, isTelegramSecurityEnabled } from "../system-config"
import { ensureInviteCodeColumns } from "../user/invite_config"
import { t } from "../i18n"
import {
    clearAdminSessionCookie,
    getAdminSessionTokenFromRequest,
    validateAdminSession,
} from "./auth_shared"

const app = new Hono<HonoCustomType>()
export const api = fromHono(app)

const PUBLIC_AUTH_ROUTES = new Set([
    "/api/admin/auth/login",
    "/api/admin/auth/verify",
]);

app.use('/api/admin/*', async (c, next) => {
    await db.ensureReady(c);
    await next();
});

// 邀请码相关的管理员接口依赖 v3 新增的两列（owner_user_id / signup_bonus）。
// 线上老库第一次调用时必须先补列，否则 INSERT 会 500。
// 用 promise 缓存，避免并发请求重复 ALTER（D1 重复 ADD COLUMN 会报错）。
let adminInviteColumnsPromise: Promise<void> | null = null;
app.use('/api/admin/invite*', async (c, next) => {
    if (!adminInviteColumnsPromise) {
        adminInviteColumnsPromise = ensureInviteCodeColumns(c).catch((error) => {
            adminInviteColumnsPromise = null;
            throw error;
        });
    }

    await adminInviteColumnsPromise;
    await next();
});

// Authentication Middleware - using environment variable or admin session
app.use('/api/admin/*', async (c, next) => {
    if (PUBLIC_AUTH_ROUTES.has(c.req.path)) {
        await next();
        return;
    }

    const sessionToken = getAdminSessionTokenFromRequest(c);

    if (sessionToken) {
        if (await validateAdminSession(c, sessionToken)) {
            await next();
            return;
        }

        clearAdminSessionCookie(c);
    }

    const systemConfig = await getSystemConfig(c);
    const securityEnabled = isTelegramSecurityEnabled(systemConfig.adminSecurity);
    const token = c.req.header('x-admin-token');
    const adminToken = c.env.ADMIN_TOKEN;

    if (!securityEnabled && token && adminToken && token === adminToken) {
        await next();
        return;
    }

    return c.text(
        securityEnabled
            ? t(c.get('lang') || 'zh-CN', 'auth.telegramRequired')
            : t(c.get('lang') || 'zh-CN', 'auth.unauthorized'),
        401
    );
});

api.post("/api/admin/db_initialize", DBInitializeEndpoint)

// Authentication routes
api.post("/api/admin/auth/login", AdminLoginStartEndpoint)
api.post("/api/admin/auth/verify", AdminLoginVerifyEndpoint)
api.post("/api/admin/auth/logout", AdminLogoutEndpoint)

api.get("/api/admin/channel", ChannelGetEndpoint)
api.post("/api/admin/channel/:key", ChannelUpsertEndpoint)
api.delete("/api/admin/channel/:key", ChannelDeleteEndpoint)
api.post("/api/admin/channel/models/fetch", ChannelFetchModelsEndpoint)

// Token management routes
api.get("/api/admin/token", TokenListEndpoint)
api.post("/api/admin/token/:key", TokenUpsertEndpoint)
api.post("/api/admin/token/:key/reset", TokenResetUsageEndpoint)
api.delete("/api/admin/token/:key", TokenDeleteEndpoint)

// 邀请码管理路由
api.get("/api/admin/invite", InviteListEndpoint)

// 邀请返利全局配置（用户侧 v3）
//
// ⚠ 顺序很重要：这两条必须放在 /api/admin/invite/:code 之前。
// Hono 按注册顺序匹配，若 :code 在前，POST /api/admin/invite/rewards
// 会被当成「把邀请码 rewards 改配置」，返回的是邀请码对象而不是返利配置，
// 且完全不报错——这种静默错配极难发现。2026-11-30 实测确认过。
api.get("/api/admin/invite/rewards", InviteRewardGetEndpoint)
api.post("/api/admin/invite/rewards", InviteRewardUpdateEndpoint)

// 不带 code 的创建入口：邀请码留空时由后端自动生成。
//
// 为什么必须单独一条：Hono 的 :code 不匹配空段，POST /api/admin/invite/ 和
// /api/admin/invite 都会 404，handle 里那句「rawCode 为空则 generateInviteCode()」
// 永远执行不到——页面上表现为「留空创建」直接报「请求的资源不存在」。
// 必须排在 :code 之前，否则会被当成「把邀请码 xxx 改配置」。
api.post("/api/admin/invite", InviteUpsertEndpoint)
api.post("/api/admin/invite/:code", InviteUpsertEndpoint)
api.delete("/api/admin/invite/:code", InviteDeleteEndpoint)

// 公告管理（用户侧 v3）
api.get("/api/admin/announcement", AnnouncementListEndpoint)
api.post("/api/admin/announcement", AnnouncementUpsertEndpoint)
api.delete("/api/admin/announcement/:id", AnnouncementDeleteEndpoint)

// 兑换码管理路由（用户侧 v2）
api.get("/api/admin/redemption", RedemptionListEndpoint)
api.post("/api/admin/redemption", RedemptionUpsertEndpoint)
api.delete("/api/admin/redemption/:code", RedemptionDeleteEndpoint)

// Pricing management routes
api.get("/api/admin/pricing", PricingGetEndpoint)
api.post("/api/admin/pricing", PricingUpdateEndpoint)
api.get("/api/admin/billing/config", BillingConfigGetEndpoint)
api.post("/api/admin/billing/config", BillingConfigUpdateEndpoint)
api.get("/api/admin/system/config", SystemConfigGetEndpoint)
api.post("/api/admin/system/config", SystemConfigUpdateEndpoint)
api.post("/api/admin/system/telegram/test", TelegramTestMessageEndpoint)

// Analytics management routes
api.get("/api/admin/analytics/overview", AnalyticsOverviewEndpoint)
api.get("/api/admin/analytics/trend", AnalyticsTrendEndpoint)
api.get("/api/admin/analytics/breakdown", AnalyticsBreakdownEndpoint)
api.get("/api/admin/analytics/events", AnalyticsEventsEndpoint)
api.get("/api/admin/usage-logs", UsageLogSearchEndpoint)

// ===== 用户管理（管理员）=====
api.get("/api/admin/users", AdminUserListEndpoint)
api.patch("/api/admin/users/:id", AdminUserUpdateEndpoint)
api.post("/api/admin/users/:id/password", AdminUserPasswordEndpoint)
// 删除用户：必须回传 confirmEmail 二次确认，见 user_admin_api.ts 的说明
api.delete("/api/admin/users/:id", AdminUserDeleteEndpoint)

// ===== 请求日志（管理员）=====
api.get("/api/admin/logs", AdminLogListEndpoint)
api.get("/api/admin/logs/stats", AdminLogStatsEndpoint)
api.delete("/api/admin/logs", AdminLogDeleteEndpoint)
api.get("/api/admin/logs/retention", AdminLogRetentionGetEndpoint)
api.post("/api/admin/logs/retention", AdminLogRetentionUpdateEndpoint)