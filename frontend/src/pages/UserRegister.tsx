import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useUserAuthStore } from "@/store/user-auth";
import { useToast } from "@/components/ui/use-toast";

// 用户注册页（邀请码 + 邮箱 + 显示名 + 密码 + 确认密码）
export function UserRegister() {
    const navigate = useNavigate();
    const { user, isLoading, register } = useUserAuthStore();
    const { addToast } = useToast();
    const [inviteCode, setInviteCode] = useState("");
    const [email, setEmail] = useState("");
    const [displayName, setDisplayName] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);

    // 已登录直接去我的 Key
    if (!isLoading && user) {
        return <Navigate to="/user/tokens" replace />;
    }

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setError("");

        // 前端校验：密码至少 8 位、两次输入一致
        if (password.length < 8) {
            setError("密码至少需要 8 位");
            return;
        }
        if (password !== confirmPassword) {
            setError("两次输入的密码不一致");
            return;
        }
        if (!inviteCode.trim()) {
            setError("请填写邀请码");
            return;
        }

        setIsSubmitting(true);
        try {
            await register({
                email: email.trim(),
                password,
                inviteCode: inviteCode.trim(),
                displayName: displayName.trim() || undefined,
            });
            addToast("注册成功，已自动登录", "success");
            navigate("/user/tokens", { replace: true });
        } catch (err) {
            setError(err instanceof Error ? err.message : "注册失败，请稍后重试");
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="flex min-h-[80vh] items-center justify-center p-4">
            <Card className="w-full max-w-md">
                <CardHeader>
                    <CardTitle>注册</CardTitle>
                    <CardDescription>本站为邀请制，注册需要有效邀请码</CardDescription>
                </CardHeader>
                <CardContent>
                    <form onSubmit={handleSubmit} className="space-y-4">
                        <div className="space-y-2">
                            <Label htmlFor="inviteCode">邀请码</Label>
                            <Input
                                id="inviteCode"
                                type="text"
                                placeholder="请输入邀请码"
                                value={inviteCode}
                                onChange={(e) => setInviteCode(e.target.value)}
                                required
                            />
                        </div>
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
                            <Label htmlFor="displayName">显示名（可选）</Label>
                            <Input
                                id="displayName"
                                type="text"
                                placeholder="怎么称呼你"
                                value={displayName}
                                onChange={(e) => setDisplayName(e.target.value)}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="password">密码</Label>
                            <Input
                                id="password"
                                type="password"
                                autoComplete="new-password"
                                placeholder="至少 8 位"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                minLength={8}
                                required
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="confirmPassword">确认密码</Label>
                            <Input
                                id="confirmPassword"
                                type="password"
                                autoComplete="new-password"
                                placeholder="再输入一次密码"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                minLength={8}
                                required
                            />
                        </div>
                        {error && (
                            <Alert variant="destructive">
                                <AlertDescription>{error}</AlertDescription>
                            </Alert>
                        )}
                        <Button type="submit" className="w-full" disabled={isSubmitting}>
                            {isSubmitting ? "注册中…" : "注册"}
                        </Button>
                        <p className="text-center text-sm text-muted-foreground">
                            已有账号？{" "}
                            <Link to="/user/login" className="text-primary underline-offset-4 hover:underline">
                                直接登录
                            </Link>
                        </p>
                    </form>
                </CardContent>
            </Card>
        </div>
    );
}