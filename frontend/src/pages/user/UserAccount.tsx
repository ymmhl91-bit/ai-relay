import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Mail, ShieldCheck, User as UserIcon } from "lucide-react";
import { apiClient } from "@/api/client";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/components/ui/use-toast";
import { useUserAuthStore } from "@/store/user-auth";
import { formatQuota } from "@/lib/user-quota";

/**
 * 账号设置（USER_FRONTEND_V2_CONTRACT.md 3.4）
 *
 * 只开放「改密码」。邮箱与显示名要走管理员审批——
 * 让用户自己改邮箱等于把「邀请码换来的账号」变成可以随意换身份的账号。
 *
 * 改密码成功后后端会清空该用户全部会话（含当前），因此这里必须跳回登录页。
 */
export function UserAccount() {
    const navigate = useNavigate();
    const { addToast } = useToast();
    const { user, logout } = useUserAuthStore();

    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState("");

    const changeMutation = useMutation({
        mutationFn: async () => {
            if (!currentPassword) {
                throw new Error("请输入当前密码");
            }
            if (newPassword.length < 8) {
                throw new Error("新密码至少 8 位");
            }
            if (newPassword.length > 128) {
                throw new Error("新密码最多 128 位");
            }
            if (newPassword !== confirmPassword) {
                throw new Error("两次输入的新密码不一致");
            }
            if (newPassword === currentPassword) {
                throw new Error("新密码不能与当前密码相同");
            }

            const response = await apiClient.userChangePassword(currentPassword, newPassword);
            if (response.success === false) {
                throw new Error(response.message || "修改失败，请稍后重试");
            }

            return response;
        },
        onSuccess: async () => {
            setError("");
            addToast("密码已更新，请重新登录", "success");
            // 后端已清空全部会话，本地状态也一并清掉
            await logout();
            navigate("/user/login", { replace: true });
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "修改失败，请稍后重试");
        },
    });

    const handleSubmit = (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        changeMutation.mutate();
    };

    return (
        <PageContainer
            title="账号设置"
            description="查看账号信息并修改密码"
        >
            <div className="space-y-4">
                {/* 账号信息（只读） */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <UserIcon className="h-4 w-4" />
                            账号信息
                        </CardTitle>
                        <CardDescription>
                            邮箱与显示名需要联系管理员修改
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <div className="flex items-center gap-2.5">
                            <Mail className="h-4 w-4 text-muted-foreground" />
                            <div className="min-w-0">
                                <div className="text-[11px] text-muted-foreground">邮箱</div>
                                <div className="truncate text-sm font-medium">
                                    {user?.email ?? "—"}
                                </div>
                            </div>
                        </div>

                        {user?.displayName && (
                            <div className="flex items-center gap-2.5">
                                <UserIcon className="h-4 w-4 text-muted-foreground" />
                                <div className="min-w-0">
                                    <div className="text-[11px] text-muted-foreground">显示名</div>
                                    <div className="truncate text-sm font-medium">
                                        {user.displayName}
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="flex items-center gap-2.5">
                            <ShieldCheck className="h-4 w-4 text-muted-foreground" />
                            <div className="min-w-0">
                                <div className="text-[11px] text-muted-foreground">账号额度</div>
                                <div className="text-sm font-medium">
                                    {user ? formatQuota(user.quotaTotal) : "—"}
                                </div>
                            </div>
                        </div>
                    </CardContent>
                </Card>

                {/* 修改密码 */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-base">修改密码</CardTitle>
                        <CardDescription>
                            修改成功后所有设备上的登录状态都会失效，需要重新登录
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <form onSubmit={handleSubmit} className="space-y-3">
                            <div className="space-y-1.5">
                                <Label htmlFor="currentPassword">当前密码</Label>
                                <Input
                                    id="currentPassword"
                                    type="password"
                                    value={currentPassword}
                                    onChange={(e) => setCurrentPassword(e.target.value)}
                                    autoComplete="current-password"
                                />
                            </div>

                            <div className="space-y-1.5">
                                <Label htmlFor="newPassword">新密码</Label>
                                <Input
                                    id="newPassword"
                                    type="password"
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    autoComplete="new-password"
                                    minLength={8}
                                    maxLength={128}
                                />
                                <p className="text-[11px] text-muted-foreground">
                                    至少 8 位，建议混合字母、数字与符号
                                </p>
                            </div>

                            <div className="space-y-1.5">
                                <Label htmlFor="confirmPassword">确认新密码</Label>
                                <Input
                                    id="confirmPassword"
                                    type="password"
                                    value={confirmPassword}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    autoComplete="new-password"
                                    minLength={8}
                                    maxLength={128}
                                />
                            </div>

                            {error && (
                                <Alert variant="destructive">
                                    <AlertDescription>{error}</AlertDescription>
                                </Alert>
                            )}

                            <Button type="submit" disabled={changeMutation.isPending}>
                                {changeMutation.isPending ? "提交中…" : "修改密码"}
                            </Button>
                        </form>
                    </CardContent>
                </Card>
            </div>
        </PageContainer>
    );
}