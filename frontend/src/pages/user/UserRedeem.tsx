import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Gift, Info, Ticket } from "lucide-react";
import { apiClient } from "@/api/client";
import { formatQuota } from "@/lib/user-quota";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { QuotaStrip } from "@/components/layout/UserLayout";
import { type RedeemResult } from "@/types";

/**
 * 兑换码（USER_FRONTEND_V2_CONTRACT.md 5.6）
 *
 * 只支持「加额度」。不做并发数、不做试用权限——原因见契约 1.2 节。
 * 兑换码大小写敏感，与参考图一致。
 */
export function UserRedeem() {
    const queryClient = useQueryClient();
    const [code, setCode] = useState("");
    const [error, setError] = useState("");
    const [success, setSuccess] = useState<RedeemResult | null>(null);

    const usageQuery = useQuery({
        queryKey: ["user-usage"],
        queryFn: async () => {
            const response = await apiClient.userUsage();
            return response.data ?? null;
        },
    });

    const redeemMutation = useMutation({
        mutationFn: async (rawCode: string) => {
            const trimmed = rawCode.trim();
            if (!trimmed) {
                throw new Error("请输入兑换码");
            }

            const response = await apiClient.userRedeem(trimmed);
            if (!response.data) {
                throw new Error(response.message || "兑换失败，请稍后重试");
            }

            return response.data;
        },
        onSuccess: (data) => {
            setError("");
            setSuccess(data);
            setCode("");
            // 额度变了：账号用量、Key 列表、仪表盘都要刷新
            queryClient.invalidateQueries({ queryKey: ["user-usage"] });
            queryClient.invalidateQueries({ queryKey: ["user-tokens"] });
            queryClient.invalidateQueries({ queryKey: ["user-dashboard"] });
        },
        onError: (err) => {
            setSuccess(null);
            setError(err instanceof Error ? err.message : "兑换失败，请稍后重试");
        },
    });

    const handleSubmit = (event: React.FormEvent) => {
        event.preventDefault();
        setError("");
        setSuccess(null);
        redeemMutation.mutate(code);
    };

    return (
        <PageContainer
            title="兑换码"
            description="输入兑换码为账号充值额度"
        >
            {/* 当前额度 */}
            {usageQuery.data && (
                <div className="mb-6">
                    <QuotaStrip
                        quotaTotal={usageQuery.data.quotaTotal}
                        usedTotal={usageQuery.data.usedTotal}
                        remaining={usageQuery.data.remaining}
                    />
                </div>
            )}

            <div className="space-y-4">
                {/* 兑换表单 */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <Ticket className="h-4 w-4" />
                            兑换码
                        </CardTitle>
                        <CardDescription>
                            兑换成功后额度立即到账，可直接用于所有 Key
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <form onSubmit={handleSubmit} className="space-y-3">
                            <div className="space-y-1.5">
                                <Label htmlFor="redeemCode">兑换码</Label>
                                <Input
                                    id="redeemCode"
                                    type="text"
                                    placeholder="请输入兑换码"
                                    value={code}
                                    onChange={(e) => setCode(e.target.value)}
                                    autoComplete="off"
                                    spellCheck={false}
                                    maxLength={128}
                                />
                                <p className="text-[11px] text-muted-foreground">
                                    兑换码区分大小写，请完整复制粘贴
                                </p>
                            </div>

                            {error && (
                                <Alert variant="destructive">
                                    <AlertDescription>{error}</AlertDescription>
                                </Alert>
                            )}

                            {success && (
                                <Alert className="border-emerald-500/40 bg-emerald-500/5">
                                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                                    <AlertDescription className="text-emerald-700 dark:text-emerald-400">
                                        {success.notConsumed
                                            ? (success.message || "当前账号已是无限额度，兑换码未消耗")
                                            : `已充值 ${formatQuota(success.amount)}，当前总额度 ${formatQuota(success.quotaTotal)}`}
                                    </AlertDescription>
                                </Alert>
                            )}

                            <Button type="submit" disabled={redeemMutation.isPending || !code.trim()}>
                                <Gift className="h-4 w-4" />
                                {redeemMutation.isPending ? "兑换中…" : "兑换"}
                            </Button>
                        </form>
                    </CardContent>
                </Card>

                {/* 说明 */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <Info className="h-4 w-4" />
                            关于兑换码
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                            <li>· 每个兑换码可使用次数有限，用完后无法再次兑换</li>
                            <li>· 兑换码区分大小写，前后空格会自动去除</li>
                            <li>· 充值额度进入账号总额度，所有 Key 共享</li>
                            <li>· 如果账号已是无限额度，兑换码不会被消耗</li>
                            <li>· 兑换遇到问题请联系管理员</li>
                        </ul>
                    </CardContent>
                </Card>
            </div>
        </PageContainer>
    );
}