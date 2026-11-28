import { type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Zap, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUserAuthStore } from "@/store/user-auth";
import { useToast } from "@/components/ui/use-toast";

// 用户侧轻量布局：只有顶栏（站名 / 用户信息 / 登出），不含管理员侧边栏
// 与 AppLayout 完全独立，互不影响
interface UserLayoutProps {
    children: ReactNode;
}

export function UserLayout({ children }: UserLayoutProps) {
    const navigate = useNavigate();
    const { user, logout } = useUserAuthStore();
    const { addToast } = useToast();

    const handleLogout = async () => {
        await logout();
        addToast("已退出登录", "info");
        navigate("/user/login", { replace: true });
    };

    return (
        <div className="flex min-h-screen flex-col">
            <header className="sticky top-0 z-30 flex items-center justify-between border-b bg-card/80 px-4 py-2.5 backdrop-blur-sm">
                <div className="flex items-center gap-2">
                    <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-primary/70">
                        <Zap className="h-3.5 w-3.5 text-white" />
                    </div>
                    <span className="text-sm font-semibold tracking-tight">AI Relay 用户中心</span>
                </div>
                {user && (
                    <div className="flex items-center gap-3">
                        <span className="hidden max-w-[200px] truncate text-sm text-muted-foreground sm:inline">
                            {user.displayName || user.email}
                        </span>
                        <Button variant="ghost" size="sm" onClick={handleLogout}>
                            <LogOut className="h-4 w-4" />
                            退出登录
                        </Button>
                    </div>
                )}
            </header>
            <main className="flex-1 bg-background gradient-mesh grid-pattern">
                <div className="mx-auto w-full max-w-5xl">{children}</div>
            </main>
        </div>
    );
}