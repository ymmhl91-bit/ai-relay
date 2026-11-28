import { useState, type FormEvent } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Copy, Trash2, KeyRound, AlertTriangle } from "lucide-react";
import { apiClient } from "@/api/client";
import { type CreatedUserToken, USER_TOKEN_LIMIT } from "@/types";
import { formatQuota } from "@/lib/user-quota";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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

// 我的 Key：列表（打码）、创建（完整 key 仅显示一次）、删除、额度与用量
export function UserTokens() {
    const queryClient = useQueryClient();
    const { addToast } = useToast();

    // 创建对话框状态
    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [newKeyName, setNewKeyName] = useState("");
    const [createError, setCreateError] = useState("");
    // 创建成功后的完整 key（仅此一次，关闭弹窗即丢弃）
    const [createdToken, setCreatedToken] = useState<CreatedUserToken | null>(null);
    const [copied, setCopied] = useState(false);
    // 删除确认对话框：id 用于删除定位，key 只用于界面展示
    const [deleteTarget, setDeleteTarget] = useState<{ id: number; key: string; name: string } | null>(null);

    const tokensQuery = useQuery({
        queryKey: ["user-tokens"],
        queryFn: async () => {
            const response = await apiClient.listUserTokens();
            return response.data ?? [];
        },
    });

    const usageQuery = useQuery({
        queryKey: ["user-usage"],
        queryFn: async () => {
            const response = await apiClient.userUsage();
            return response.data ?? null;
        },
    });

    const tokens = tokensQuery.data ?? [];
    const usage = usageQuery.data;
    const reachedLimit = tokens.length >= USER_TOKEN_LIMIT;

    const createMutation = useMutation({
        mutationFn: async (name: string) => {
            // 第一版不传 channel_keys，省略 = 可用全部渠道
            const response = await apiClient.createUserToken(name);
            if (!response.data) {
                throw new Error(response.message || "创建失败，请稍后重试");
            }
            return response.data;
        },
        onSuccess: (data) => {
            setIsCreateOpen(false);
            setNewKeyName("");
            setCreateError("");
            setCopied(false);
            // 完整 key 只在这里出现一次
            setCreatedToken(data);
            queryClient.invalidateQueries({ queryKey: ["user-tokens"] });
            queryClient.invalidateQueries({ queryKey: ["user-usage"] });
        },
        onError: (error) => {
            setCreateError(error instanceof Error ? error.message : "创建失败，请稍后重试");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (tokenId: number) => {
            // 路径参数用列表返回的 rowid（数字），明文 key 不参与传输
            await apiClient.deleteUserToken(tokenId);
        },
        onSuccess: () => {
            setDeleteTarget(null);
            addToast("Key 已删除", "success");
            queryClient.invalidateQueries({ queryKey: ["user-tokens"] });
            queryClient.invalidateQueries({ queryKey: ["user-usage"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "删除失败，请稍后重试", "error");
            setDeleteTarget(null);
        },
    });

    const handleCreateSubmit = (e: FormEvent) => {
        e.preventDefault();
        setCreateError("");
        const name = newKeyName.trim();
        if (!name) {
            setCreateError("请填写 Key 名称");
            return;
        }
        createMutation.mutate(name);
    };

    const handleCopyKey = async () => {
        if (!createdToken) {
            return;
        }
        try {
            await navigator.clipboard.writeText(createdToken.key);
            setCopied(true);
            addToast("完整 Key 已复制到剪贴板", "success");
        } catch {
            // 剪贴板不可用时退化为选中文本提示手动复制
            addToast("复制失败，请手动选中复制", "warning");
        }
    };

    return (
        <PageContainer
            title="我的 Key"
            description="管理你的 API Key，查看额度与用量"
            actions={
                <div className="flex flex-col items-end gap-1">
                    <Button onClick={() => setIsCreateOpen(true)} disabled={reachedLimit || tokensQuery.isLoading}>
                        <Plus className="h-4 w-4" />
                        创建 Key
                    </Button>
                    {reachedLimit && (
                        <span className="text-xs text-muted-foreground">
                            已达上限（每个账号最多 {USER_TOKEN_LIMIT} 个），删除旧 Key 后可再创建
                        </span>
                    )}
                </div>
            }
        >
            {/* 额度卡片：原始计费单位 ÷ 1e9 显示为元 */}
            <div className="mb-6 grid gap-4 sm:grid-cols-3">
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">总额度</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {usage ? formatQuota(usage.totalQuota) : "…"}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">已使用</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {usage ? formatQuota(usage.used) : "…"}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">剩余</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {usage ? formatQuota(usage.remaining) : "…"}
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* Key 列表 */}
            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-base">
                        <KeyRound className="h-4 w-4" />
                        API Key 列表
                        <Badge variant="secondary">{tokens.length} / {USER_TOKEN_LIMIT}</Badge>
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    {tokensQuery.isLoading ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">加载中…</p>
                    ) : tokensQuery.isError ? (
                        <Alert variant="destructive">
                            <AlertDescription>
                                {tokensQuery.error instanceof Error ? tokensQuery.error.message : "加载失败，请刷新重试"}
                            </AlertDescription>
                        </Alert>
                    ) : tokens.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                            还没有 Key，点击右上角「创建 Key」开始使用
                        </p>
                    ) : (
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>名称</TableHead>
                                    <TableHead>Key（已打码）</TableHead>
                                    <TableHead>额度</TableHead>
                                    <TableHead>已用</TableHead>
                                    <TableHead>创建时间</TableHead>
                                    <TableHead className="text-right">操作</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {tokens.map((token) => (
                                    <TableRow key={token.key}>
                                        <TableCell className="font-medium">{token.name}</TableCell>
                                        <TableCell>
                                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{token.key}</code>
                                        </TableCell>
                                        <TableCell>{formatQuota(token.totalQuota)}</TableCell>
                                        <TableCell>{formatQuota(token.usage)}</TableCell>
                                        <TableCell className="text-muted-foreground">{token.createdAt}</TableCell>
                                        <TableCell className="text-right">
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="text-destructive hover:text-destructive"
                                                onClick={() => setDeleteTarget({ id: token.id, key: token.key, name: token.name })}
                                            >
                                                <Trash2 className="h-4 w-4" />
                                                删除
                                            </Button>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    )}
                </CardContent>
            </Card>

            {/* 创建 Key 对话框 */}
            <Dialog open={isCreateOpen} onOpenChange={(open) => {
                setIsCreateOpen(open);
                if (!open) {
                    setNewKeyName("");
                    setCreateError("");
                }
            }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>创建 Key</DialogTitle>
                        <DialogDescription>
                            新 Key 默认可使用全部渠道，共享账号额度
                        </DialogDescription>
                    </DialogHeader>
                    <form onSubmit={handleCreateSubmit} className="space-y-4">
                        <div className="space-y-2">
                            <Label htmlFor="keyName">Key 名称</Label>
                            <Input
                                id="keyName"
                                type="text"
                                placeholder="例如：我的笔记本"
                                value={newKeyName}
                                onChange={(e) => setNewKeyName(e.target.value)}
                                maxLength={50}
                                required
                            />
                        </div>
                        {createError && (
                            <Alert variant="destructive">
                                <AlertDescription>{createError}</AlertDescription>
                            </Alert>
                        )}
                        <DialogFooter className="gap-2">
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

            {/* 完整 Key 展示对话框：仅此一次，关闭后无法再看到 */}
            <Dialog open={createdToken !== null} onOpenChange={(open) => {
                if (!open) {
                    setCreatedToken(null);
                    setCopied(false);
                }
            }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Key 创建成功</DialogTitle>
                        <DialogDescription>
                            「{createdToken?.name}」已创建，额度 {createdToken ? formatQuota(createdToken.totalQuota) : ""}
                        </DialogDescription>
                    </DialogHeader>
                    <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>完整 Key 只显示这一次！</AlertTitle>
                        <AlertDescription>
                            关闭此窗口后将永远无法再次查看完整 Key，请立即复制并妥善保存。
                        </AlertDescription>
                    </Alert>
                    <div className="flex items-center gap-2">
                        <code className="min-w-0 flex-1 select-all break-all rounded-md border bg-muted px-3 py-2 text-xs">
                            {createdToken?.key}
                        </code>
                        <Button type="button" variant={copied ? "success" : "default"} onClick={handleCopyKey}>
                            <Copy className="h-4 w-4" />
                            {copied ? "已复制" : "复制"}
                        </Button>
                    </div>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => {
                            setCreatedToken(null);
                            setCopied(false);
                        }}>
                            我已保存，关闭
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* 删除确认对话框 */}
            <Dialog open={deleteTarget !== null} onOpenChange={(open) => {
                if (!open) {
                    setDeleteTarget(null);
                }
            }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>删除 Key</DialogTitle>
                        <DialogDescription>
                            确定要删除「{deleteTarget?.name}」（{deleteTarget?.key}）吗？
                            删除后使用该 Key 的应用将立即失效，此操作不可恢复。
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
                            onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
                        >
                            {deleteMutation.isPending ? "删除中…" : "确认删除"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </PageContainer>
    );
}