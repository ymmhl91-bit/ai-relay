import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Gift, Info, Plus, Save, Users } from "lucide-react";
import { apiClient } from "@/api/client";
import { formatQuota } from "@/lib/user-quota";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";

/**
 * 邀请好友（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 5.1 / 5.3）
 *
 * 三条必须让用户看见的事实：
 * 1. 邀请一人你得多少、对方得多少 —— 数字来自后端 rules，不写死
 * 2. 邀请码不可删除，只能改配置 —— 这是防刷额度的设计结果，不是缺陷
 * 3. 被邀请人邮箱是打码的 —— 邀请者没有理由看到别人的完整邮箱
 */
export function UserInvite() {
    const queryClient = useQueryClient();
    const { addToast } = useToast();

    const [maxUses, setMaxUses] = useState("");
    const [note, setNote] = useState("");
    const [copied, setCopied] = useState(false);

    const inviteQuery = useQuery({
        queryKey: ["user-invite"],
        queryFn: async () => {
            const response = await apiClient.myInvite();
            return response.data ?? null;
        },
    });

    const data = inviteQuery.data;
    const rules = data?.rules;
    const myCode = data?.code ?? null;
    const invited = data?.invited ?? [];

    const registerUrl = useMemo(() => {
        if (!myCode?.code) {
            return "";
        }
        return `${window.location.origin}/user/register?invite=${encodeURIComponent(myCode.code)}`;
    }, [myCode?.code]);

    const createMutation = useMutation({
        mutationFn: async () => {
            const response = await apiClient.createMyInvite({
                max_uses: maxUses.trim() ? Number(maxUses) : undefined,
                note: note.trim() || undefined,
            });
            if (response.success === false) {
                throw new Error(response.message || "创建失败，请稍后重试");
            }
            return response;
        },
        onSuccess: () => {
            addToast("邀请码已创建", "success");
            setMaxUses("");
            setNote("");
            queryClient.invalidateQueries({ queryKey: ["user-invite"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "创建失败", "error");
        },
    });

    const updateMutation = useMutation({
        mutationFn: async () => {
            const response = await apiClient.updateMyInvite({
                max_uses: maxUses.trim() ? Number(maxUses) : undefined,
                note: note.trim(),
            });
            if (response.success === false) {
                throw new Error(response.message || "保存失败，请稍后重试");
            }
            return response;
        },
        onSuccess: () => {
            addToast("已保存", "success");
            queryClient.invalidateQueries({ queryKey: ["user-invite"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "保存失败", "error");
        },
    });

    const handleCopy = async (value: string, label: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
            addToast(`${label}已复制`, "success");
        } catch {
            addToast("复制失败，请手动选中复制", "warning");
        }
    };

    return (
        <PageContainer
            title="邀请好友"
            description="把你的邀请码发给朋友，双方都能拿到额度"
        >
            {/* 奖励规则：必须是页面上最显眼的一块 */}
            {rules && (
                <Card className="mb-5 border-primary/30 bg-primary/[0.03]">
                    <CardContent className="pt-4">
                        <div className="flex items-start gap-3">
                            <Gift className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary" />
                            <div>
                                <div className="text-sm font-semibold">
                                    通过我的邀请码注册，你得 {formatQuota(rules.inviterRewardRaw)}，对方得 {formatQuota(rules.inviteeRewardRaw)}
                                </div>
                                <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                                    金额由管理员统一设置，可能随时调整；每次注册按当时的金额结算。
                                    对方注册成功后额度立即到账，你的奖励同样即时到账。
                                </div>
                                {/* 上限进度：让用户提前知道自己还能邀请几个人，
                                    而不是拉了十个人才发现被拒 */}
                                {rules.capRaw > 0 && (
                                    <div className="mt-2 text-[11px] leading-relaxed">
                                        <span className="text-muted-foreground">额度使用：</span>
                                        <span className="font-medium">
                                            {formatQuota(rules.usedRaw)} / {formatQuota(rules.capRaw)}
                                        </span>
                                        <span className="text-muted-foreground">
                                            （剩余 {formatQuota(rules.remainingRaw ?? 0)}，含对方到账部分）
                                        </span>
                                        {(rules.remainingRaw ?? 0) < rules.inviteeRewardRaw && (
                                            <div className="mt-1 text-amber-600 dark:text-amber-400">
                                                剩余额度不足一次邀请，继续邀请会被拒绝。请联系管理员调整上限。
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    </CardContent>
                </Card>
            )}

            {inviteQuery.isError && (
                <Alert variant="destructive" className="mb-5">
                    <AlertDescription>
                        {inviteQuery.error instanceof Error
                            ? inviteQuery.error.message
                            : "加载失败，请刷新重试"}
                    </AlertDescription>
                </Alert>
            )}

            {inviteQuery.isLoading ? (
                <p className="py-12 text-center text-sm text-muted-foreground">加载中…</p>
            ) : myCode ? (
                <>
                    {/* 我的邀请码 */}
                    <Card className="mb-5">
                        <CardHeader className="pb-3">
                            <CardTitle className="flex items-center justify-between text-base">
                                <span>我的邀请码</span>
                                <Badge variant="secondary">
                                    已用 {myCode.usedCount} / {myCode.maxUses}
                                </Badge>
                            </CardTitle>
                            <CardDescription>
                                每个账号只有一个邀请码，不可删除，只能修改配置
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-3">
                            <div className="flex items-center gap-2">
                                <code className="min-w-0 flex-1 select-all break-all rounded-md border bg-muted px-3 py-2.5 text-sm font-semibold tracking-wider">
                                    {myCode.code}
                                </code>
                                <Button
                                    type="button"
                                    variant={copied ? "success" : "default"}
                                    onClick={() => handleCopy(myCode.code, "邀请码")}
                                >
                                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                                    {copied ? "已复制" : "复制"}
                                </Button>
                            </div>

                            <div className="space-y-1">
                                <Label className="text-xs text-muted-foreground">注册链接</Label>
                                <div className="flex items-center gap-2">
                                    <code className="min-w-0 flex-1 select-all break-all rounded-md border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                                        {registerUrl}
                                    </code>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => handleCopy(registerUrl, "注册链接")}
                                    >
                                        <Copy className="h-3.5 w-3.5" />
                                        复制
                                    </Button>
                                </div>
                            </div>

                            <div className="rounded-md border bg-muted/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
                                朋友打开上面的链接，或用邀请码 <code className="text-foreground">{myCode.code}</code> 注册，
                                双方额度会自动到账。
                            </div>

                            {/* 改配置 */}
                            <div className="grid gap-3 border-t pt-3 sm:grid-cols-[1fr_2fr_auto]">
                                <div className="space-y-1.5">
                                    <Label htmlFor="maxUses" className="text-xs">可用次数</Label>
                                    <Input
                                        id="maxUses"
                                        type="number"
                                        min={1}
                                        max={10000}
                                        placeholder={String(myCode.maxUses)}
                                        value={maxUses}
                                        onChange={(e) => setMaxUses(e.target.value)}
                                    />
                                </div>
                                <div className="space-y-1.5">
                                    <Label htmlFor="note" className="text-xs">备注（只有自己看得到）</Label>
                                    <Input
                                        id="note"
                                        type="text"
                                        maxLength={100}
                                        placeholder={myCode.note || "例如：给群友的码"}
                                        value={note}
                                        onChange={(e) => setNote(e.target.value)}
                                    />
                                </div>
                                <div className="flex items-end">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={() => updateMutation.mutate()}
                                        disabled={updateMutation.isPending || (!maxUses.trim() && !note.trim())}
                                    >
                                        <Save className="h-3.5 w-3.5" />
                                        {updateMutation.isPending ? "保存中…" : "保存"}
                                    </Button>
                                </div>
                            </div>

                            <p className="text-[11px] text-muted-foreground">
                                可用次数只能调大不能调小到已用次数以下；调大后邀请码立刻恢复可用。
                            </p>
                        </CardContent>
                    </Card>

                    {/* 已邀请 */}
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="flex items-center gap-2 text-base">
                                <Users className="h-4 w-4" />
                                我邀请的人
                                <Badge variant="secondary">{invited.length}</Badge>
                            </CardTitle>
                            <CardDescription>
                                累计获得 {formatQuota(data?.totalRewardRaw ?? 0)}
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            {invited.length === 0 ? (
                                <p className="py-8 text-center text-sm text-muted-foreground">
                                    还没有人通过你的邀请码注册
                                </p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>被邀请人</TableHead>
                                                <TableHead>注册时间</TableHead>
                                                <TableHead className="text-right">我的奖励</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {invited.map((record, index) => (
                                                <TableRow key={`${record.email}-${index}`}>
                                                    <TableCell>
                                                        <code className="text-xs">{record.email}</code>
                                                    </TableCell>
                                                    <TableCell className="text-[11px] text-muted-foreground">
                                                        {record.createdAt}
                                                    </TableCell>
                                                    <TableCell className="text-right font-medium tabular-nums">
                                                        {formatQuota(record.rewardRaw)}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </>
            ) : (
                /* 还没建过 */
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <Plus className="h-4 w-4" />
                            创建我的邀请码
                        </CardTitle>
                        <CardDescription>
                            每个账号只能创建一次，创建后不可删除，只能修改可用次数与备注
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1.5">
                                <Label htmlFor="createMaxUses" className="text-xs">可用次数</Label>
                                <Input
                                    id="createMaxUses"
                                    type="number"
                                    min={1}
                                    max={10000}
                                    placeholder="默认 10"
                                    value={maxUses}
                                    onChange={(e) => setMaxUses(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="createNote" className="text-xs">备注（选填）</Label>
                                <Input
                                    id="createNote"
                                    type="text"
                                    maxLength={100}
                                    placeholder="例如：给群友的码"
                                    value={note}
                                    onChange={(e) => setNote(e.target.value)}
                                />
                            </div>
                        </div>

                        <Alert>
                            <Info className="h-4 w-4" />
                            <AlertDescription className="text-[11px] leading-relaxed">
                                邀请码一旦创建就<span className="font-semibold">不能删除</span>。
                                这是为了防止「建码 → 小号注册 → 删码 → 再建码」刷额度；
                                可用次数与备注随时可以改。
                            </AlertDescription>
                        </Alert>

                        <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending}>
                            <Plus className="h-4 w-4" />
                            {createMutation.isPending ? "创建中…" : "创建邀请码"}
                        </Button>
                    </CardContent>
                </Card>
            )}
        </PageContainer>
    );
}