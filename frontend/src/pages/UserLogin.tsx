import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useUserAuthStore } from "@/store/user-auth";
import { useToast } from "@/components/ui/use-toast";

// 用户登录页（邮箱 + 密码，Cookie 认证）
export function UserLogin() {
    const navigate = useNavigate();
    const { user, isLoading, login } = useUserAuthStore();
    const { addToast } = useToast();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);

    // 已登录直接去我的 Key
    if (!isLoading && user) {
        return <Navigate to="/user/dashboard" replace />;
    }

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setError("");
        setIsSubmitting(true);
        try {
            await login(email.trim(), password);
            addToast("登录成功", "success");
            navigate("/user/dashboard", { replace: true });
        } catch (err) {
            setError(err instanceof Error ? err.message : "登录失败，请稍后重试");
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="flex min-h-[80vh] items-center justify-center p-4">
            <Card className="w-full max-w-md">
                <CardHeader>
                    <CardTitle>登录</CardTitle>
                    <CardDescription>使用邮箱和密码登录，管理你的 API Key</CardDescription>
                </CardHeader>
                <CardContent>
                    <form onSubmit={handleSubmit} className="space-y-4">
                        <div className="space-y-2">
                            <Label htmlFor="email">邮箱</Label>
                            <Input
                                id="email"
                                type="email"
                                autoComplete="email"
                                placeholder="you@example.com"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                required
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="password">密码</Label>
                            <Input
                                id="password"
                                type="password"
                                autoComplete="current-password"
                                placeholder="请输入密码"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                required
                            />
                        </div>
                        {error && (
                            <Alert variant="destructive">
                                <AlertDescription>{error}</AlertDescription>
                            </Alert>
                        )}
                        <Button type="submit" className="w-full" disabled={isSubmitting}>
                            {isSubmitting ? "登录中…" : "登录"}
                        </Button>
                        <p className="text-center text-sm text-muted-foreground">
                            还没有账号？{" "}
                            <Link to="/user/register" className="text-primary underline-offset-4 hover:underline">
                                用邀请码注册
                            </Link>
                        </p>
                    </form>
                </CardContent>
            </Card>
        </div>
    );
}