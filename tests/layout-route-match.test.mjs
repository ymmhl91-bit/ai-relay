// 布局路由判据回归测试。
//
// 背景（2026-11-28 线上 bug）：
//   LayoutSwitch 用 pathname.startsWith("/user") 判断是否用用户端布局，
//   而管理员的「用户」页路径是 /users —— 它同样以 "/user" 开头，
//   于是管理员点侧边栏「用户」时整块换成了用户面板：
//     - 已登录普通用户账号 → 直接看到自己的用户中心
//     - 没登录用户账号 → 布局是用户壳，内容还是管理员页（错位）
//
// 这个测试把路径判据钉死，防止以后再犯同类前缀错误。
//
// 运行：node tests/layout-route-match.test.mjs

import { build } from "esbuild";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = new URL("..", import.meta.url).pathname;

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

const run = async () => {
    const dir = mkdtempSync(join(tmpdir(), "layout-route-"));
    const helperPath = join(dir, "helper.ts");
    const outfile = join(dir, "helper.mjs");

    try {
        // 直接从 App.tsx 里抽出判据逻辑来测。
        // 为避免把整个 React 树打进来，这里复制的是源码里那一行的**等价表达式**，
        // 并且额外断言源码本身没有回退到 startsWith("/user")。
        const appSource = readFileSync(join(ROOT, "frontend/src/App.tsx"), "utf8");

        // 剥掉注释行再检查，否则注释里为了说明「不要这么写」而出现的示例
        // 会被误判成真的这么写了。
        const codeOnly = appSource
            .split("\n")
            .filter((line) => {
                const t = line.trim();
                return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
            })
            .join("\n");

        console.log("\n[1] 源码层面：不能再出现裸 startsWith(\"/user\")");

        check(
            "App.tsx 代码里不含 startsWith(\"/user\")",
            !/pathname\.startsWith\(\s*["']\/user["']\s*\)/.test(codeOnly),
            (codeOnly.match(/.*startsWith\(\s*["']\/user["']\s*\).*/) || [""])[0],
        );

        check(
            "App.tsx 使用的是 /user/ 前缀形式",
            /startsWith\(\s*["']\/user\/["']\s*\)/.test(appSource),
        );

        check(
            "App.tsx 同时判了 === \"/user\"",
            /===\s*["']\/user["']/.test(appSource),
        );

        // ===== 行为层面：跑一份与源码等价的实现，验证路径分类 =====
        writeFileSync(helperPath, `
export function isUserShellPath(path: string): boolean {
    return path === "/user" || path.startsWith("/user/");
}
`);

        await build({
            entryPoints: [helperPath],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            logLevel: "silent",
        });

        const { isUserShellPath } = await import(pathToFileURL(outfile).href);

        console.log("\n[2] 用户端路径 → 用户壳");

        for (const path of [
            "/user",
            "/user/dashboard",
            "/user/tokens",
            "/user/tokens/new",
            "/user/models",
            "/user/invite",
            "/user/announcements",
            "/user/redeem",
            "/user/account",
            "/user/login",
            "/user/register",
        ]) {
            check(`${path} 判为用户壳`, isUserShellPath(path) === true);
        }

        console.log("\n[3] 管理端路径 → 管理员壳（关键：/users 不能误判）");

        for (const path of [
            "/users",                 // ← 本次 bug 的元凶
            "/users/anything",
            "/dashboard",
            "/channels",
            "/channels/new",
            "/tokens",
            "/pricing",
            "/invites",
            "/announcements",         // 管理员公告页
            "/usage-logs",
            "/logs",
            "/api-test",
            "/settings",
            "/",
            "/userx",
            "/user-settings",
            "/usermgr",
        ]) {
            check(`${path} 判为管理员壳`, isUserShellPath(path) === false);
        }

        console.log("\n[4] 边界：与 /user 同前缀但不同的路径");

        check("/userz 不是用户壳", isUserShellPath("/userz") === false);
        check("/user-account 不是用户壳", isUserShellPath("/user-account") === false);
        check("大写的 /User 不是用户壳（路径大小写敏感）", isUserShellPath("/User") === false);

        console.log(`\n===== layout-route-match: ${pass} passed, ${fail} failed =====`);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }

    if (fail > 0) {
        process.exit(1);
    }
};

run().catch((error) => {
    console.error("测试执行失败:", error);
    process.exit(1);
});