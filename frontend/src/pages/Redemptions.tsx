import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Check, Plus, Ticket, Trash2, RefreshCw } from "lucide-react";
import { apiClient } from "@/api/client";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import type { AdminRedemptionCode } from "@/types";

/**
 * 管理员兑换码管理（USER_FRONTEND_V2_CONTRACT.md 第 4 节）
 *
 * 前端收「元」，后端换算原始计费单位（1 元 = 1e9）。
 * 兑换码大小写敏感，与用户侧兑换一致，不做 toUpperCase。
 */

const MAX_AMOUNT_YUAN = 1_000_000;

// 有效期预设（天）；null = 永不过期
const EXPIRY_PRESETS: Array<{ label: string; days: number | null }> = [
    { label: "永不过期", days: null },
    { label: "7 天", days: 7 },
    { label: "30 天", days: 30 },
    { label: "90 天", days: 90 },
    { label: "1 年", days: 365 },
];

const buildExpiresAt = (days: number | null): string | null => {
    if (days === null) {
        return null;
    }
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
};

const formatYuan = (value: number): string => {
    if (!Number.isFinite(value)) {
        return "—";
    }
    if (value > 0 && value < 0.01) {
        return `¥${value.toFixed(4)}`;
    }
    return `¥${value.toFixed(2)}`;
};

const formatTime = (value: string | null): string => {
    if (!value) {
        return "永不过期";
    }
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) {
        return value;
    }
    return new Date(parsed).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    });
};

export function Redemptions() {
    const queryClient = useQueryClient();
    const { addToast } = useToast();

    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [amountYuan, setAmountYuan] = useState("");
    const [maxUses, setMaxUses] = useState("1");
    const [expiryDays, setExpiryDays] = useState<number | null>(null);
    const [note, setNote] = useState("");
    const [customCode, setCustomCode] = useState("");
    const [createError, setCreateError] = useState("");

    // 刚创建的码：单独放大展示，方便复制分发
    const [justCreated, setJustCreated] = useState<AdminRedemptionCode | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<AdminRedemptionCode | null>(null);
    const [copiedCode, setCopiedCode] = useState<string | null>(null);

    const listQuery = useQuery({
        queryKey: ["admin-redemptions"],
        queryFn: async () => {
            const response = await apiClient.listRedemptionCodes();
            return response.data ?? [];
        },
    });

    const items = listQuery.data ?? [];

    // 汇总
    const totalCount = items.length;
    const totalIssuedYuan = items.reduce((sum, item) => sum + item.amountYuan, 0);
    const totalUsed = items.reduce((sum, item) => sum + item.usedCount, 0);

    const resetForm = () => {
        setAmountYuan("");
        setMaxUses("1");
        setExpiryDays(null);
        setNote("");
        setCustomCode("");
        setCreateError("");
    };

    const createMutation = useMutation({
        mutationFn: async () => {
            const amount = Number(amountYuan);
            if (!Number.isFinite(amount) || amount <= 0) {
                throw new Error("请填写大于 0 的金额");
            }
            if (amount > MAX_AMOUNT_YUAN) {
                throw new Error(`单张兑换码金额不能超过 ${MAX_AMOUNT_YUAN} 元`);
            }

            const uses = Number(maxUses);
            if (!Number.isInteger(uses) || uses < 1) {
                throw new Error("可用次数必须是大于 0 的整数");
            }

            const rawCode = customCode.trim();
            // 后端只接受大写字母、数字与短横线，前端先挡一层给出可读提示
            if (rawCode && !/^[A-Z0-9-]{4,64}$/.test(rawCode)) {
                throw new Error("自定义码只能用大写字母、数字与短横线，长度 4-64");
            }

            const response = await apiClient.createRedemptionCode({
                amount_yuan: amount,
                max_uses: uses,
                expires_at: buildExpiresAt(expiryDays),
                note: note.trim() || undefined,
                code: rawCode || undefined,
            });

            if (!response.success || !response.data) {
                throw new Error(response.message || "创建失败");
            }

            return response.data;
        },
        onSuccess: (data) => {
            setIsCreateOpen(false);
            resetForm();
            setJustCreated(data);
            addToast("兑换码已创建", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-redemptions"] });
        },
        onError: (error) => {
            setCreateError(error instanceof Error ? error.message : "创建失败");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (code: string) => {
            await apiClient.deleteRedemptionCode(code);
        },
        onSuccess: () => {
            setDeleteTarget(null);
            addToast("兑换码已删除", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-redemptions"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "删除失败", "error");
            setDeleteTarget(null);
        },
    });

    const handleCopy = async (code: string) => {
        try {
            await navigator.clipboard.writeText(code);
            setCopiedCode(code);
            window.setTimeout(() => setCopiedCode(null), 1500);
        } catch {
            addToast("复制失败，请手动选中复制", "warning");
        }
    };

    return (
        <PageContainer
            title="兑换码"
            description="生成兑换码给用户充值额度。用户侧在「兑换码」页输入即可"
            actions={
                <div className="flex gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => listQuery.refetch()}
                        disabled={listQuery.isFetching}
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${listQuery.isFetching ? "animate-spin" : ""}`} />
                        刷新
                    </Button>
                    <Button onClick={() => { resetForm(); setIsCreateOpen(true); }}>
                        <Plus className="h-4 w-4" />
                        新建兑换码
                    </Button>
                </div>
            }
        >
            {/* 概览 */}
            <div className="mb-6 grid gap-4 sm:grid-cols-3">
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">兑换码总数</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">{totalCount}</div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">面值合计</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">{formatYuan(totalIssuedYuan)}</div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">已被兑换次数</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">{totalUsed}</div>
                    </CardContent>
                </Card>
            </div>

            {listQuery.isError && (
                <Alert variant="destructive" className="mb-5">
                    <AlertDescription>
                        {listQuery.error instanceof Error ? listQuery.error.message : "加载失败"}
                    </AlertDescription>
                </Alert>
            )}

            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-base">
                        <Ticket className="h-4 w-4" />
                        兑换码列表
                        <Badge variant="secondary">{items.length}</Badge>
                    </CardTitle>
                    <CardDescription>
                        兑换码区分大小写，分发时请完整复制。删除后用户无法再兑换
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {listQuery.isLoading ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">加载中…</p>
                    ) : items.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                            还没有兑换码，点击右上角「新建兑换码」开始
                        </p>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>兑换码</TableHead>
                                        <TableHead>面值</TableHead>
                                        <TableHead>使用</TableHead>
                                        <TableHead>有效期</TableHead>
                                        <TableHead>备注</TableHead>
                                        <TableHead className="text-right">操作</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {items.map((item) => {
                                        const exhausted = item.usedCount >= item.maxUses;
                                        return (
                                            <TableRow key={item.code}>
                                                <TableCell>
                                                    <div className="flex items-center gap-1.5">
                                                        <code className="text-xs font-semibold tracking-wide">
                                                            {item.code}
                                                        </code>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleCopy(item.code)}
                                                            className="text-muted-foreground transition-colors hover:text-foreground"
                                                            title="复制兑换码"
                                                        >
                                                            {copiedCode === item.code
                                                                ? <Check className="h-3 w-3 text-emerald-500" />
                                                                : <Copy className="h-3 w-3" />}
                                                        </button>
                                                    </div>
                                                </TableCell>
                                                <TableCell className="font-medium tabular-nums">
                                                    {formatYuan(item.amountYuan)}
                                                </TableCell>
                                                <TableCell>
                                                    <span className={exhausted ? "text-muted-foreground" : ""}>
                                                        {item.usedCount} / {item.maxUses}
                                                    </span>
                                                    {exhausted && (
                                                        <Badge variant="secondary" className="ml-1.5 text-[10px]">
                                                            已用完
                                                        </Badge>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-[11px] text-muted-foreground">
                                                    {formatTime(item.expiresAt)}
                                                </TableCell>
                                                <TableCell className="max-w-[160px] truncate text-[11px] text-muted-foreground">
                                                    {item.note || "—"}
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="text-destructive hover:text-destructive"
                                                        onClick={() => setDeleteTarget(item)}
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                        删除
                                                    </Button>
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* 新建对话框 */}
            <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>新建兑换码</DialogTitle>
                        <DialogDescription>
                            金额按元填写，用户兑换后额度立刻到账。兑换码区分大小写
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1.5">
                                <Label htmlFor="rd-amount">面值（元）</Label>
                                <Input
                                    id="rd-amount"
                                    type="number"
                                    min={0.01}
                                    step="0.01"
                                    placeholder="例如：5"
                                    value={amountYuan}
                                    onChange={(e) => setAmountYuan(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="rd-uses">可用次数</Label>
                                <Input
                                    id="rd-uses"
                                    type="number"
                                    min={1}
                                    placeholder="默认 1"
                                    value={maxUses}
                                    onChange={(e) => setMaxUses(e.target.value)}
                                />
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label>有效期</Label>
                            <div className="flex flex-wrap gap-2">
                                {EXPIRY_PRESETS.map((preset) => (
                                    <button
                                        key={preset.label}
                                        type="button"
                                        onClick={() => setExpiryDays(preset.days)}
                                        className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                                            expiryDays === preset.days
                                                ? "border-primary bg-primary text-primary-foreground"
                                                : "border-border text-muted-foreground hover:bg-muted"
                                        }`}
                                    >
                                        {preset.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="rd-note">备注（选填）</Label>
                            <Input
                                id="rd-note"
                                type="text"
                                maxLength={200}
                                placeholder="例如：双十一活动"
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                            />
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="rd-code">自定义码面（选填）</Label>
                            <Input
                                id="rd-code"
                                type="text"
                                placeholder="留空自动生成 RD-XXXXXXXX"
                                value={customCode}
                                onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                                maxLength={64}
                            />
                            <p className="text-[11px] text-muted-foreground">
                                只用大写字母、数字与短横线。自动生成的格式是 RD- 加 16 位大写十六进制
                            </p>
                        </div>

                        {createError && (
                            <Alert variant="destructive">
                                <AlertDescription>{createError}</AlertDescription>
                            </Alert>
                        )}
                    </div>

                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setIsCreateOpen(false)}>
                            取消
                        </Button>
                        <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending}>
                            {createMutation.isPending ? "创建中…" : "创建"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* 创建成功后放大展示，方便复制分发 */}
            <Dialog
                open={justCreated !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setJustCreated(null);
                    }
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>兑换码已创建</DialogTitle>
                        <DialogDescription>
                            面值 {justCreated ? formatYuan(justCreated.amountYuan) : ""}
                            ，可用 {justCreated?.maxUses ?? 0} 次
                            {justCreated?.expiresAt ? `，${formatTime(justCreated.expiresAt)} 过期` : "，永不过期"}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="flex items-center gap-2">
                        <code className="min-w-0 flex-1 select-all break-all rounded-md border bg-muted px-3 py-2.5 text-sm font-semibold tracking-wider">
                            {justCreated?.code}
                        </code>
                        <Button
                            type="button"
                            variant="default"
                            onClick={() => justCreated && handleCopy(justCreated.code)}
                        >
                            <Copy className="h-4 w-4" />
                            复制
                        </Button>
                    </div>

                    <div className="rounded-md border bg-muted/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
                        把上面这串发给用户，让他在「兑换码」页粘贴即可。
                        兑换码<span className="font-semibold text-foreground">区分大小写</span>，请勿手抄。
                    </div>

                    <DialogFooter>
                        <Button variant="outline" onClick={() => setJustCreated(null)}>
                            关闭
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* 删除确认 */}
            <Dialog
                open={deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setDeleteTarget(null);
                    }
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>删除兑换码</DialogTitle>
                        <DialogDescription>
                            确定要删除「{deleteTarget?.code}」（面值{" "}
                            {deleteTarget ? formatYuan(deleteTarget.amountYuan) : ""}）吗？
                            删除后用户将无法再用它兑换，已兑换出去的额度不会回收。
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                            取消
                        </Button>
                        <Button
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