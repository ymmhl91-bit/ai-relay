import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Copy, Ticket } from "lucide-react";
import { apiClient } from "@/api/client";
import { type InviteCode } from "@/types";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";

// 与后端 MAX_USES_LIMIT 保持一致的上限提示（提交仍由后端校验）
const MAX_USES_HINT = 1000;

export function InviteCodes() {
    const { addToast } = useToast();
    const queryClient = useQueryClient();

    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [customCode, setCustomCode] = useState("");
    const [maxUses, setMaxUses] = useState("1");
    const [expiresAt, setExpiresAt] = useState("");
    const [note, setNote] = useState("");
    const [createError, setCreateError] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<InviteCode | null>(null);

    const invitesQuery = useQuery({
        queryKey: ["admin-invites"],
        queryFn: async () => {
            const response = await apiClient.listInviteCodes();
            return response.data ?? [];
        },
    });

    const invites = invitesQuery.data ?? [];

    // 汇总：总数、还剩可用次数的、已用尽的
    const summary = useMemo(() => {
        let available = 0;
        let exhausted = 0;
        for (const item of invites) {
            if (item.usedCount < item.maxUses) {
                available += 1;
            } else {
                exhausted += 1;
            }
        }
        return { total: invites.length, available, exhausted };
    }, [invites]);

    const createMutation = useMutation({
        mutationFn: async () => {
            const parsedUses = Number(maxUses);
            if (!Number.isInteger(parsedUses) || parsedUses < 1) {
                throw new Error("可用次数必须是正整数");
            }
            // 路径参数：留空则由后端自动生成
            await apiClient.upsertInviteCode(customCode.trim(), {
                max_uses: parsedUses,
                // 本地 datetime-local 值是 "YYYY-MM-DDTHH:mm"，转成 ISO 交给后端
                expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
                note: note.trim(),
            });
        },
        onSuccess: () => {
            setIsCreateOpen(false);
            setCustomCode("");
            setMaxUses("1");
            setExpiresAt("");
            setNote("");
            setCreateError("");
            addToast("邀请码已创建", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-invites"] });
        },
        onError: (error) => {
            setCreateError(error instanceof Error ? error.message : "创建失败");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (code: string) => {
            await apiClient.deleteInviteCode(code);
        },
        onSuccess: () => {
            setDeleteTarget(null);
            addToast("邀请码已删除", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-invites"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "删除失败", "error");
            setDeleteTarget(null);
        },
    });

    const handleCopy = async (code: string) => {
        try {
            await navigator.clipboard.writeText(code);
            addToast(`已复制 ${code}`, "success");
        } catch {
            addToast("复制失败，请手动选中复制", "warning");
        }
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        setCreateError("");
        createMutation.mutate();
    };

    return (
        <PageContainer
            title="邀请码"
            description="朋友凭邀请码注册。每个码可限制使用次数与有效期"
            actions={
                <Button onClick={() => setIsCreateOpen(true)}>
                    <Plus className="h-4 w-4" />
                    新建邀请码
                </Button>
            }
        >
            {/* 邀请返利全局配置（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 4.2） */}
            <InviteRewardCard />

            {/* 概览 */}
            <div className="mb-6 grid gap-4 sm:grid-cols-3">
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">总邀请码</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">{summary.total}</div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">仍可用</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold text-green-600 dark:text-green-500">{summary.available}</div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">已用尽</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold text-muted-foreground">{summary.exhausted}</div>
                    </CardContent>
                </Card>
            </div>

            {/* 注册入口提示 */}
            <Alert className="mb-6">
                <Ticket className="h-4 w-4" />
                <AlertDescription className="text-xs leading-relaxed">
                    把邀请码和注册地址一起发给朋友：
                    <code className="mx-1 select-all rounded bg-muted px-1.5 py-0.5">
                        {window.location.origin}/user/register
                    </code>
                </AlertDescription>
            </Alert>

            {/* 列表 */}
            <Card>
                <CardContent className="p-0">
                    {invitesQuery.isLoading ? (
                        <div className="p-8 text-center text-sm text-muted-foreground">加载中…</div>
                    ) : invites.length === 0 ? (
                        <div className="p-8 text-center text-sm text-muted-foreground">
                            还没有邀请码，点右上角「新建邀请码」创建一个
                        </div>
                    ) : (
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>邀请码</TableHead>
                                    <TableHead>使用情况</TableHead>
                                    <TableHead>有效期</TableHead>
                                    <TableHead>备注</TableHead>
                                    <TableHead className="text-right">操作</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {invites.map((invite) => {
                                    const exhausted = invite.usedCount >= invite.maxUses;
                                    const expired = invite.expiresAt
                                        ? new Date(invite.expiresAt).getTime() < Date.now()
                                        : false;
                                    return (
                                        <TableRow key={invite.code}>
                                            <TableCell>
                                                <div className="flex items-center gap-2">
                                                    <code className="select-all rounded bg-muted px-2 py-0.5 text-xs font-medium">
                                                        {invite.code}
                                                    </code>
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="ghost"
                                                        className="h-6 w-6 p-0"
                                                        onClick={() => handleCopy(invite.code)}
                                                    >
                                                        <Copy className="h-3 w-3" />
                                                    </Button>
                                                </div>
                                            </TableCell>
                                            <TableCell>
                                                <span className="text-sm">
                                                    {invite.usedCount} / {invite.maxUses}
                                                </span>
                                                {exhausted && (
                                                    <Badge variant="secondary" className="ml-2 text-xs">
                                                        已用尽
                                                    </Badge>
                                                )}
                                            </TableCell>
                                            <TableCell className="text-sm text-muted-foreground">
                                                {invite.expiresAt
                                                    ? new Date(invite.expiresAt).toLocaleDateString("zh-CN")
                                                    : "永久"}
                                                {expired && (
                                                    <Badge variant="destructive" className="ml-2 text-xs">
                                                        已过期
                                                    </Badge>
                                                )}
                                            </TableCell>
                                            <TableCell className="max-w-[200px] truncate text-sm text-muted-foreground">
                                                {invite.note || "—"}
                                            </TableCell>
                                            <TableCell className="text-right">
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="text-destructive hover:text-destructive"
                                                    onClick={() => setDeleteTarget(invite)}
                                                >
                                                    <Trash2 className="h-4 w-4" />
                                                    删除
                                                </Button>
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    )}
                </CardContent>
            </Card>

            {/* 新建对话框 */}
            <Dialog open={isCreateOpen} onOpenChange={(open) => {
                setIsCreateOpen(open);
                if (!open) {
                    setCreateError("");
                }
            }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>新建邀请码</DialogTitle>
                        <DialogDescription>
                            邀请码可不填，留空则自动生成一个随机码
                        </DialogDescription>
                    </DialogHeader>
                    <form onSubmit={handleSubmit} className="space-y-4">
                        <div>
                            <Label htmlFor="custom-code">邀请码（可选）</Label>
                            <Input
                                id="custom-code"
                                value={customCode}
                                onChange={(e) => setCustomCode(e.target.value)}
                                placeholder="留空自动生成，如 FRIEND2026"
                                maxLength={64}
                            />
                            <p className="mt-1 text-xs text-muted-foreground">
                                会自动转成大写。已存在的码会被覆盖配置（使用次数保留）。
                            </p>
                        </div>
                        <div>
                            <Label htmlFor="max-uses">可注册次数</Label>
                            <Input
                                id="max-uses"
                                type="number"
                                min={1}
                                max={MAX_USES_HINT}
                                value={maxUses}
                                onChange={(e) => setMaxUses(e.target.value)}
                            />
                        </div>
                        <div>
                            <Label htmlFor="expires-at">有效期（可选）</Label>
                            <Input
                                id="expires-at"
                                type="datetime-local"
                                value={expiresAt}
                                onChange={(e) => setExpiresAt(e.target.value)}
                            />
                            <p className="mt-1 text-xs text-muted-foreground">留空表示永久有效</p>
                        </div>
                        <div>
                            <Label htmlFor="note">备注（可选）</Label>
                            <Input
                                id="note"
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="如：给张三"
                            />
                        </div>
                        {createError && (
                            <Alert variant="destructive">
                                <AlertDescription>{createError}</AlertDescription>
                            </Alert>
                        )}
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>
                                取消
                            </Button>
                            <Button type="submit" disabled={createMutation.isPending}>
                                {createMutation.isPending ? "创建中…" : "创建"}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            {/* 删除确认 */}
            <Dialog open={deleteTarget !== null} onOpenChange={(open) => {
                if (!open) {
                    setDeleteTarget(null);
                }
            }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>删除邀请码</DialogTitle>
                        <DialogDescription>
                            确定删除「{deleteTarget?.code}」吗？
                            删除后该码立即失效，已经用它注册的用户不受影响。
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>
                            取消
                        </Button>
                        <Button
                            type="button"
                            variant="destructive"
                            disabled={deleteMutation.isPending}
                            onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.code)}
                        >
                            {deleteMutation.isPending ? "删除中…" : "确认删除"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </PageContainer>
    );
}

/**
 * 邀请返利全局配置卡片
 *
 * 两个金额影响的是「普通用户邀请码」注册时的发放金额。
 * 管理员邀请码的赠送额度在各自的码上设置（signup_bonus），不走这里。
 */
function InviteRewardCard() {
    const { addToast } = useToast();
    const queryClient = useQueryClient();

    const [newUserYuan, setNewUserYuan] = useState("");
    const [inviterYuan, setInviterYuan] = useState("");
    const [capYuan, setCapYuan] = useState("");

    const rewardQuery = useQuery({
        queryKey: ["admin-invite-rewards"],
        queryFn: async () => {
            const response = await apiClient.getInviteRewards();
            return response.data ?? null;
        },
    });

    const rewards = rewardQuery.data;

    // 从后端拿到值后填进输入框（只在首次或刷新后填，避免覆盖用户正在编辑的内容）
    const [seeded, setSeeded] = useState(false);
    if (rewards && !seeded) {
        setNewUserYuan(String(rewards.newUserRewardYuan));
        setInviterYuan(String(rewards.inviterRewardYuan));
        setCapYuan(String(rewards.capYuan));
        setSeeded(true);
    }

    const saveMutation = useMutation({
        mutationFn: async () => {
            const newUser = Number(newUserYuan);
            const inviter = Number(inviterYuan);
            const cap = capYuan.trim() === "" ? 0 : Number(capYuan);
            if (!Number.isFinite(newUser) || newUser < 0) {
                throw new Error("被邀请人奖励必须是非负数");
            }
            if (!Number.isFinite(inviter) || inviter < 0) {
                throw new Error("邀请者奖励必须是非负数");
            }
            if (!Number.isFinite(cap) || cap < 0) {
                throw new Error("累计上限必须是非负数（0 表示不限制）");
            }
            // 前端先挡一次：单次发放超过上限时，任何注册都会被拒。
            // 后端也会校验，这里只是让错误更早出现。
            if (cap > 0 && newUser + inviter > cap) {
                throw new Error(
                    `单次发放合计 ${newUser + inviter} 元超过上限 ${cap} 元，这样任何注册都会被拒`
                );
            }
            const response = await apiClient.updateInviteRewards(newUser, inviter, cap);
            if (!response.success) {
                throw new Error(response.message || "保存失败");
            }
            return response;
        },
        onSuccess: () => {
            addToast("返利金额已更新", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-invite-rewards"] });
            // 用户侧规则展示也要跟着变
            queryClient.invalidateQueries({ queryKey: ["user-invite"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "保存失败", "error");
        },
    });

    return (
        <Card className="mb-6 border-primary/30">
            <CardHeader className="pb-3">
                <CardTitle className="text-base">邀请返利金额</CardTitle>
                <p className="text-xs text-muted-foreground">
                    用户用自己邀请码拉人注册时的发放金额。管理员邀请码的赠送额度在各自的码上设置，不在这里。
                </p>
                <p className="text-xs text-muted-foreground">
                    累计上限按「该邀请码发出的全部额度」计算（邀请者返利 + 被邀请人赠送），
                    不是只算邀请者那一份——只算邀请者的话，注册小号这条路一分都堵不住。
                    0 表示不限制。
                </p>
            </CardHeader>
            <CardContent>
                <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                    <div className="space-y-1.5">
                        <Label htmlFor="rewardNewUser" className="text-xs">被邀请人获得（元）</Label>
                        <Input
                            id="rewardNewUser"
                            type="number"
                            min={0}
                            step="0.01"
                            value={newUserYuan}
                            onChange={(e) => setNewUserYuan(e.target.value)}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="rewardInviter" className="text-xs">邀请者获得（元）</Label>
                        <Input
                            id="rewardInviter"
                            type="number"
                            min={0}
                            step="0.01"
                            value={inviterYuan}
                            onChange={(e) => setInviterYuan(e.target.value)}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="rewardCap" className="text-xs">累计上限（元，0=不限）</Label>
                        <Input
                            id="rewardCap"
                            type="number"
                            min={0}
                            step="0.01"
                            value={capYuan}
                            onChange={(e) => setCapYuan(e.target.value)}
                        />
                    </div>
                    <div className="flex items-end">
                        <Button
                            variant="outline"
                            onClick={() => saveMutation.mutate()}
                            disabled={saveMutation.isPending}
                        >
                            {saveMutation.isPending ? "保存中…" : "保存"}
                        </Button>
                    </div>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                    填入 0 表示不发奖励。修改后只影响之后的注册，已发放的不回收。
                </p>
            </CardContent>
        </Card>
    );
}