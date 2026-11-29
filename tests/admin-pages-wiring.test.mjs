// 管理端功能完整性测试。
//
// 背景（2026-11-28 用户反馈）：
//   兑换码的后端接口（/api/admin/redemption）早就写好了，curl 也能建码，
//   但管理端**从来没有做页面** —— 侧边栏没入口、App.tsx 没路由、没有 Redemptions.tsx。
//   用户侧能兑换，管理员却发不出码，功能等于半残。
//
// 这个测试专门防「接口做了、页面忘了」，把每个管理端功能的三处接线钉死：
//   1. 页面文件存在
//   2. App.tsx 有对应路由
//   3. Sidebar 有对应入口
//
// 运行：node tests/admin-pages-wiring.test.mjs

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const PAGES = join(ROOT, "frontend/src/pages");
const APP = join(ROOT, "frontend/src/App.tsx");
const SIDEBAR = join(ROOT, "frontend/src/components/layout/Sidebar.tsx");

let pass = 0;
let fail = 0;

const check = (name, condition, detail = "") => {
    if (condition) {
        pass += 1;
        console.log(`  PASS  ${name}`);
    } else {
        fail += 1;
        console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`);
    }
};

// 管理端功能清单：页面文件 / 路由 / 侧边栏 href
const ADMIN_FEATURES = [
    { name: "总览看板", file: "Analytics.tsx", route: "/dashboard", href: "/dashboard" },
    { name: "渠道管理", file: "Channels.tsx", route: "/channels", href: "/channels" },
    { name: "令牌管理", file: "Tokens.tsx", route: "/tokens", href: "/tokens" },
    { name: "定价管理", file: "Pricing.tsx", route: "/pricing", href: "/pricing" },
    { name: "邀请码", file: "InviteCodes.tsx", route: "/invites", href: "/invites" },
    { name: "兑换码", file: "Redemptions.tsx", route: "/redemptions", href: "/redemptions" },
    { name: "公告", file: "Announcements.tsx", route: "/announcements", href: "/announcements" },
    { name: "用户", file: "Users.tsx", route: "/users", href: "/users" },
    { name: "使用日志", file: "UsageLogs.tsx", route: "/usage-logs", href: "/usage-logs" },
    { name: "请求日志", file: "RequestLogs.tsx", route: "/logs", href: "/logs" },
    { name: "操练场", file: "ApiTest.tsx", route: "/api-test", href: "/api-test" },
    { name: "系统设置", file: "SystemSettings.tsx", route: "/settings", href: "/settings" },
];

const run = () => {
    const appSource = readFileSync(APP, "utf8");
    const sidebarSource = readFileSync(SIDEBAR, "utf8");

    console.log("\n[1] 每个管理端功能：页面文件存在");

    for (const feature of ADMIN_FEATURES) {
        check(
            `${feature.name} → ${feature.file}`,
            existsSync(join(PAGES, feature.file)),
            `缺文件 frontend/src/pages/${feature.file}`,
        );
    }

    console.log("\n[2] 每个管理端功能：App.tsx 有路由");

    for (const feature of ADMIN_FEATURES) {
        check(
            `${feature.name} → path="${feature.route}"`,
            appSource.includes(`path="${feature.route}"`),
            `App.tsx 缺路由 ${feature.route}`,
        );
    }

    console.log("\n[3] 每个管理端功能：Sidebar 有入口");

    for (const feature of ADMIN_FEATURES) {
        check(
            `${feature.name} → href="${feature.href}"`,
            sidebarSource.includes(`href: "${feature.href}"`),
            `Sidebar 缺入口 ${feature.href}`,
        );
    }

    console.log("\n[4] 路由与侧边栏一一对应（不能有孤儿）");

    // 从 Sidebar 里抽出所有 href
    const sidebarHrefs = [...sidebarSource.matchAll(/href:\s*"(\/[^"]*)"/g)].map((m) => m[1]);

    for (const href of sidebarHrefs) {
        // 侧边栏里的每个入口都要能在 App.tsx 找到路由
        const hasRoute = appSource.includes(`path="${href}"`);

        // /dashboard 这类是 redirect 或直接路由，都算
        check(`侧边栏 ${href} 有对应路由`, hasRoute, "侧边栏有入口但 App.tsx 没路由，点了会 404");
    }

    console.log("\n[5] 用户端功能同样接线完整");

    const USER_FEATURES = [
        { name: "仪表盘", file: "user/UserDashboard.tsx", route: "/user/dashboard" },
        { name: "我的 Key", file: "user/UserTokens.tsx", route: "/user/tokens" },
        { name: "创建 Key", file: "user/UserTokenCreate.tsx", route: "/user/tokens/new" },
        { name: "模型广场", file: "user/UserModelSquare.tsx", route: "/user/models" },
        { name: "邀请好友", file: "user/UserInvite.tsx", route: "/user/invite" },
        { name: "公告", file: "user/UserAnnouncements.tsx", route: "/user/announcements" },
        { name: "兑换码", file: "user/UserRedeem.tsx", route: "/user/redeem" },
        { name: "账号设置", file: "user/UserAccount.tsx", route: "/user/account" },
    ];

    for (const feature of USER_FEATURES) {
        check(
            `${feature.name} → ${feature.file}`,
            existsSync(join(PAGES, feature.file)),
            `缺文件 frontend/src/pages/${feature.file}`,
        );
        check(
            `${feature.name} → path="${feature.route}"`,
            appSource.includes(`path="${feature.route}"`),
            `App.tsx 缺路由 ${feature.route}`,
        );
    }

    console.log("\n[6] 兑换码：管理员能发、用户能兑（双向闭合）");

    const redemptionPage = join(PAGES, "Redemptions.tsx");
    check("管理端兑换页存在", existsSync(redemptionPage));

    if (existsSync(redemptionPage)) {
        const src = readFileSync(redemptionPage, "utf8");
        check("管理端调 createRedemptionCode", src.includes("createRedemptionCode"));
        check("管理端调 listRedemptionCodes", src.includes("listRedemptionCodes"));
        check("管理端调 deleteRedemptionCode", src.includes("deleteRedemptionCode"));
        // 金额必须以「元」输入，不能让人手算九位数
        check("管理端金额按元填写", src.includes("amount_yuan"));
    }

    const userRedeemPage = join(PAGES, "user/UserRedeem.tsx");
    check("用户端兑换页存在", existsSync(userRedeemPage));
    if (existsSync(userRedeemPage)) {
        check("用户端调 userRedeem", readFileSync(userRedeemPage, "utf8").includes("userRedeem"));
    }

    // 后端接口也要在
    const adminApi = join(ROOT, "src/admin/index.ts");
    const adminIndex = readFileSync(adminApi, "utf8");
    check("后端挂载 GET /api/admin/redemption", adminIndex.includes('api.get("/api/admin/redemption"'));
    check("后端挂载 POST /api/admin/redemption", adminIndex.includes('api.post("/api/admin/redemption"'));
    check("后端挂载 DELETE /api/admin/redemption/:code", adminIndex.includes('api.delete("/api/admin/redemption/:code"'));

    const userIndex = readFileSync(join(ROOT, "src/user/index.ts"), "utf8");
    check("后端挂载 POST /api/user/redeem", userIndex.includes('userApi.post("/redeem"'));

    console.log(`\n===== admin-pages-wiring: ${pass} passed, ${fail} failed =====`);

    if (fail > 0) {
        process.exit(1);
    }
};

run();