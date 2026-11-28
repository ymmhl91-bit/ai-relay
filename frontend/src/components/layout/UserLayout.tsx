import { useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
    LayoutDashboard,
    KeyRound,
    Store,
    Ticket,
    Settings,
    LogOut,
    Menu,
    X,
    Zap,
    ChevronDown,
    UserPlus,
    Megaphone,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useUserAuthStore } from "@/store/user-auth";
import { useToast } from "@/components/ui/use-toast";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AnnouncementPopup } from "./AnnouncementPopup";

/**
 * 用户侧布局（见 USER_FRONTEND_V2_CONTRACT.md 5.1 / 5.2）
 *
 * 结构：左侧边栏（可折叠）+ 右侧顶栏与内容区。
 * 与管理员 AppLayout 完全独立，互不影响。
 */

type NavItem = {
    label: string;
    href: string;
    icon: React.ComponentType<{ className?: string }>;
};

const NAV_ITEMS: NavItem[] = [
    { label: "仪表盘", href: "/user/dashboard", icon: LayoutDashboard },
    { label: "我的 Key", href: "/user/tokens", icon: KeyRound },
    { label: "模型广场", href: "/user/models", icon: Store },
    { label: "邀请好友", href: "/user/invite", icon: UserPlus },
    { label: "公告", href: "/user/announcements", icon: Megaphone },
    { label: "兑换码", href: "/user/redeem", icon: Ticket },
];

// 页面标题：用于顶栏显示当前在哪一页
const PAGE_TITLES: Array<{ prefix: string; title: string }> = [
    { prefix: "/user/dashboard", title: "仪表盘" },
    { prefix: "/user/tokens/new", title: "创建 Key" },
    { prefix: "/user/tokens", title: "我的 Key" },
    { prefix: "/user/models", title: "模型广场" },
    { prefix: "/user/invite", title: "邀请好友" },
    { prefix: "/user/announcements", title: "公告" },
    { prefix: "/user/redeem", title: "兑换码" },
    { prefix: "/user/account", title: "账号设置" },
];

const resolvePageTitle = (pathname: string): string => {
    for (const item of PAGE_TITLES) {
        if (pathname === item.prefix || pathname.startsWith(`${item.prefix}/`)) {
            return item.title;
        }
    }
    return "用户中心";
};

// 头像文字：邮箱首字母，最多两位
const buildAvatarText = (email?: string, displayName?: string): string => {
    const source = (displayName || email || "?").trim();
    if (!source) {
        return "?";
    }
    // 邮箱取 @ 前面第一段的首字母；中文显示名直接取首字
    const localPart = source.includes("@") ? source.split("@")[0] : source;
    return localPart.slice(0, 2).toUpperCase();
};

interface UserLayoutProps {
    children: ReactNode;
}

export function UserLayout({ children }: UserLayoutProps) {
    const navigate = useNavigate();
    const location = useLocation();
    const { user, logout } = useUserAuthStore();
    const { addToast } = useToast();

    // 移动端抽屉：默认收起
    const [mobileOpen, setMobileOpen] = useState(false);
    // 桌面端折叠：默认展开
    const [collapsed, setCollapsed] = useState(false);

    const currentTitle = resolvePageTitle(location.pathname);

    const handleLogout = async () => {
        await logout();
        addToast("已退出登录", "info");
        navigate("/user/login", { replace: true });
    };

    const NavLink = ({ item }: { item: NavItem }) => {
        const isActive = location.pathname === item.href
            || location.pathname.startsWith(`${item.href}/`);

        return (
            <Link
                to={item.href}
                onClick={() => setMobileOpen(false)}
                title={collapsed ? item.label : undefined}
                className={cn(
                    "group relative flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-all duration-150",
                    collapsed && "justify-center px-0",
                    isActive
                        ? "bg-primary text-primary-foreground shadow-sm shadow-primary/20"
                        : "text-muted-foreground hover:bg-muted/80 hover:text-foreground",
                )}
            >
                <item.icon className="h-[17px] w-[17px] flex-shrink-0" />
                {!collapsed && <span>{item.label}</span>}
            </Link>
        );
    };

    const sidebarContent = (
        <>
            {/* Header */}
            <div className={cn(
                "flex h-14 items-center border-b px-3",
                collapsed ? "justify-center px-0" : "justify-between",
            )}>
                {collapsed ? (
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-primary/70">
                        <Zap className="h-4 w-4 text-white" />
                    </div>
                ) : (
                    <>
                        <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-primary/70">
                                <Zap className="h-3.5 w-3.5 text-white" />
                            </div>
                            <span className="text-sm font-semibold tracking-tight">AI Relay</span>
                        </div>
                        <button
                            type="button"
                            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
                            onClick={() => setMobileOpen(false)}
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </>
                )}
            </div>

            {/* Navigation */}
            <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-3">
                {NAV_ITEMS.map((item) => (
                    <NavLink key={item.href} item={item} />
                ))}
            </nav>

            {/* Footer */}
            <div className={cn("space-y-1 border-t p-2.5", collapsed && "px-2")}>
                <Link
                    to="/user/account"
                    onClick={() => setMobileOpen(false)}
                    title={collapsed ? "账号设置" : undefined}
                    className={cn(
                        "flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors",
                        collapsed && "justify-center px-0",
                        location.pathname === "/user/account"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:bg-muted/80 hover:text-foreground",
                    )}
                >
                    <Settings className="h-[17px] w-[17px] flex-shrink-0" />
                    {!collapsed && <span>账号设置</span>}
                </Link>
                <button
                    type="button"
                    onClick={handleLogout}
                    title={collapsed ? "退出登录" : undefined}
                    className={cn(
                        "flex w-full items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors",
                        "bg-destructive/8 text-destructive hover:bg-destructive/15",
                        collapsed && "justify-center px-0",
                    )}
                >
                    <LogOut className="h-[17px] w-[17px] flex-shrink-0" />
                    {!collapsed && <span>退出登录</span>}
                </button>
            </div>
        </>
    );

    return (
        <div className="flex min-h-screen">
            {/* 桌面侧边栏 */}
            <aside
                className={cn(
                    "hidden border-r bg-card transition-all duration-300 ease-out lg:flex lg:flex-col",
                    collapsed ? "w-[68px]" : "w-60",
                )}
            >
                {sidebarContent}
            </aside>

            {/* 移动端抽屉 */}
            {mobileOpen && (
                <>
                    <div
                        className="fixed inset-0 z-40 bg-black/40 lg:hidden"
                        onClick={() => setMobileOpen(false)}
                    />
                    <aside className="fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r bg-card lg:hidden">
                        {sidebarContent}
                    </aside>
                </>
            )}

            {/* 右侧主区 */}
            <div className="flex min-w-0 flex-1 flex-col">
                <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-card/80 px-4 backdrop-blur-sm">
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
                            onClick={() => setMobileOpen(true)}
                        >
                            <Menu className="h-4 w-4" />
                        </button>
                        <button
                            type="button"
                            className="hidden rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground lg:block"
                            onClick={() => setCollapsed((prev) => !prev)}
                            title={collapsed ? "展开侧边栏" : "收起侧边栏"}
                        >
                            <Menu className="h-4 w-4" />
                        </button>
                        <h1 className="text-sm font-semibold tracking-tight">{currentTitle}</h1>
                    </div>

                    {user && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    type="button"
                                    className="flex items-center gap-2 rounded-full transition-opacity hover:opacity-80"
                                >
                                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
                                        {buildAvatarText(user.email, user.displayName)}
                                    </span>
                                    <ChevronDown className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-56">
                                {/* 邮箱与显示名：只读展示，disabled 防止误点 */}
                                <DropdownMenuItem disabled className="flex-col items-start gap-0.5 opacity-100">
                                    <span className="w-full truncate text-xs font-medium">
                                        {user.displayName || user.email}
                                    </span>
                                    {user.displayName && (
                                        <span className="w-full truncate text-[11px] text-muted-foreground">
                                            {user.email}
                                        </span>
                                    )}
                                </DropdownMenuItem>
                                <div className="my-1 h-px bg-border" />
                                <DropdownMenuItem onSelect={() => navigate("/user/account")}>
                                    <Settings className="mr-2 h-4 w-4" />
                                    账号设置
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="text-destructive focus:text-destructive"
                                    onSelect={handleLogout}
                                >
                                    <LogOut className="mr-2 h-4 w-4" />
                                    退出登录
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                </header>

                <main className="flex-1 bg-background gradient-mesh grid-pattern">
                    <div className="mx-auto w-full max-w-6xl">{children}</div>
                </main>
            </div>

            {/* 强制公告弹窗：登录后自动检测未读的强制公告，逐条弹 */}
            <AnnouncementPopup />
        </div>
    );
}

// 供页面使用的额度条组件：顶栏已含账号信息，这里只做金额展示
export function QuotaStrip({
    quotaTotal,
    usedTotal,
    remaining,
}: {
    quotaTotal: number;
    usedTotal: number;
    remaining: number;
}) {
    const formatYuan = (raw: number) => {
        if (raw === -1) {
            return "无限";
        }
        return `¥${(raw / 1e9).toFixed(2)}`;
    };

    return (
        <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border bg-card px-3 py-2">
                <div className="text-[11px] text-muted-foreground">总额度</div>
                <div className="text-base font-semibold">{formatYuan(quotaTotal)}</div>
            </div>
            <div className="rounded-lg border bg-card px-3 py-2">
                <div className="text-[11px] text-muted-foreground">已用</div>
                <div className="text-base font-semibold">{formatYuan(usedTotal)}</div>
            </div>
            <div className="rounded-lg border bg-card px-3 py-2">
                <div className="text-[11px] text-muted-foreground">剩余</div>
                <div className="text-base font-semibold text-primary">{formatYuan(remaining)}</div>
            </div>
        </div>
    );
}