import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
    Plus,
    Trash2,
    KeyRound,
    Clock,
    Gauge,
    Copy,
    Check,
} from "lucide-react";
import { apiClient } from "@/api/client";
import { type UserToken, USER_TOKEN_LIMIT } from "@/types";
import { formatQuota } from "@/lib/user-quota";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
import { QuotaStrip } from "@/components/layout/UserLayout";

/**
 * 我的 Key 列表（USER_FRONTEND_V2_CONTRACT.md 5.5 的列表部分）
 *
 * 金额显示集中在这里（需求 C）：总额度 / 已用 / 剩余。
 * 创建 Key 是独立页面，不再是弹窗。
 *
 * 老 Key 兼容：早期 Key 的 channel_keys 可能是多供应商或空（= 全部渠道），
 * 这类 Key 标注「历史 Key · 多供应商」，不做强行收窄（契约 1.3）。
 */

// 复制打码 key 附近的完整 key 是无意义的，这里只提供「复制名称」这类安全操作
const formatDate = (value: string | null | undefined): string => {
    if (!value) {
        return "—";
    }
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) {
        return value;
    }
    return new Date(parsed).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
};

const formatYuan = (raw: number | null | undefined): string => {
    if (raw === null || raw === undefined) {
        return "不限";
    }
    if (raw <= 0) {
        return "不限";
    }
    return formatQuota(raw);
};

// 限额标签：三个窗口都为空时显示「不限」
function LimitBadges({ token }: { token: UserToken }) {
    const hasAny = Boolean(token.limit5h || token.limit1d || token.limit7d);

    if (!hasAny) {
        return <span className="text-[11px] text-muted-foreground">不限</span>;
    }

    return (
        <div className="flex flex-wrap items-center gap-1">
            {token.limit5h ? (
                <Badge variant="outline" className="text-[10px] font-normal">
                    5h {formatYuan(token.limit5h)}
                </Badge>
            ) : null}
            {token.limit1d ? (
                <Badge variant="outline" className="text-[10px] font-normal">
                    1d {formatYuan(token.limit1d)}
                </Badge>
            ) : null}
            {token.limit7d ? (
                <Badge variant="outline" className="text-[10px] font-normal">
                    7d {formatYuan(token.limit7d)}
                </Badge>
            ) : null}
        </div>
    );
}

export function UserTokens() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { addToast } = useToast();

    const [deleteTarget, setDeleteTarget] = useState<{ id: number; key: string; name: string } | null>(null);
    const [copiedId, setCopiedId] = useState<number | null>(null);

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

    const deleteMutation = useMutation({
        mutationFn: async (tokenId: number) => {
            await apiClient.deleteUserToken(tokenId);
        },
        onSuccess: () => {
            setDeleteTarget(null);
            addToast("Key 已删除", "success");
            queryClient.invalidateQueries({ queryKey: ["user-tokens"] });
            queryClient.invalidateQueries({ queryKey: ["user-usage"] });
            queryClient.invalidateQueries({ queryKey: ["user-dashboard"] });
        },
        onError: (error) => {
            addToast(error instanceof Error ? error.message : "删除失败，请稍后重试", "error");
            setDeleteTarget(null);
        },
    });

    // 复制打码 key 本身没意义，这里复制「Key 名称」方便用户自己对照
    const handleCopyName = async (token: UserToken) => {
        try {
            await navigator.clipboard.writeText(token.name || token.key);
            setCopiedId(token.id);
            window.setTimeout(() => setCopiedId(null), 1500);
        } catch {
            addToast("复制失败，请手动选中复制", "warning");
        }
    };

    return (
        <PageContainer
            title="我的 Key"
            description="管理你的 API Key，查看额度与用量"
            actions={
                <div className="flex flex-col items-end gap-1">
                    <Button
                        onClick={() => navigate("/user/tokens/new")}
                        disabled={reachedLimit || tokensQuery.isLoading}
                    >
                        <Plus className="h-4 w-4" />
                        创建 Key
                    </Button>
                    {reachedLimit && (
                        <span className="text-xs text-muted-foreground">
                            已达上限（最多 {USER_TOKEN_LIMIT} 个），删除旧 Key 后可再创建
                        </span>
                    )}
                </div>
            }
        >
            {/* 额度卡片：金额显示集中在这一页（需求 C） */}
            {usage && (
                <div className="mb-6">
                    <QuotaStrip
                        quotaTotal={usage.quotaTotal}
                        usedTotal={usage.usedTotal}
                        remaining={usage.remaining}
                    />
                </div>
            )}

            {/* 接入信息 */}
            <Card className="mb-6">
                <CardHeader className="pb-3">
                    <CardTitle className="text-base">怎么用这个 Key</CardTitle>
                    <CardDescription>
                        把下面两个值填进你用的客户端（ChatBox / NextChat / Cherry Studio / Cursor / 沉浸式翻译 等）
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    <EndpointRow
                        label="接口地址（Base URL）"
                        value={`${window.location.origin}/v1`}
                        hint="OpenAI 兼容格式。若客户端提示路径重复，可去掉末尾的 /v1 只填域名"
                    />
                    <EndpointRow
                        label="API Key"
                        value="填你在下面创建的那个 sk- 开头的 Key"
                        hint="不填 Key 或 Key 无效会返回 401"
                        isPlaceholder
                    />
                    <div className="rounded-md border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
                        <div className="mb-1 font-medium text-foreground">常见客户端怎么填</div>
                        <div>· <b>ChatBox / NextChat</b>：接口地址填上面的 Base URL，模型名填模型广场里看到的</div>
                        <div>· <b>Cursor / Continue</b>：Base URL 同上，若它自动补 <code>/v1</code> 则只填域名部分</div>
                        <div>· <b>沉浸式翻译</b>：选「自定义」OpenAI，API 地址填 Base URL</div>
                        <div className="mt-1.5">
                            可用模型与实时价格见
                            <Link to="/user/models" className="mx-1 underline underline-offset-2 hover:text-foreground">
                                模型广场
                            </Link>
                        </div>
                    </div>
                </CardContent>
            </Card>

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
                        <div className="py-10 text-center">
                            <p className="text-sm text-muted-foreground">
                                还没有 Key，创建一个开始使用
                            </p>
                            <Button className="mt-3" asChild>
                                <Link to="/user/tokens/new">创建 Key</Link>
                            </Button>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>名称</TableHead>
                                        <TableHead>Key（已打码）</TableHead>
                                        <TableHead>供应商</TableHead>
                                        <TableHead>限额</TableHead>
                                        <TableHead>有效期</TableHead>
                                        <TableHead>已用</TableHead>
                                        <TableHead className="text-right">操作</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {tokens.map((token) => {
                                        const channelNames = token.channelNames ?? [];
                                        const isLegacyMulti = channelNames.length !== 1;

                                        return (
                                            <TableRow key={token.id}>
                                                <TableCell className="font-medium">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="max-w-[160px] truncate">{token.name}</span>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleCopyName(token)}
                                                            className="text-muted-foreground transition-colors hover:text-foreground"
                                                            title="复制名称"
                                                        >
                                                            {copiedId === token.id
                                                                ? <Check className="h-3 w-3 text-emerald-500" />
                                                                : <Copy className="h-3 w-3" />}
                                                        </button>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                                                        {token.key}
                                                    </code>
                                                </TableCell>
                                                <TableCell>
                                                    {isLegacyMulti ? (
                                                        <span className="text-[11px] text-muted-foreground">
                                                            历史 Key · {channelNames.length > 1 ? "多供应商" : "全部渠道"}
                                                        </span>
                                                    ) : (
                                                        <span className="text-xs">{channelNames[0]}</span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    <LimitBadges token={token} />
                                                </TableCell>
                                                <TableCell className="text-[11px] text-muted-foreground">
                                                    {token.expiresAt ? (
                                                        <span className="inline-flex items-center gap-1">
                                                            <Clock className="h-3 w-3" />
                                                            {formatDate(token.expiresAt)}
                                                        </span>
                                                    ) : (
                                                        "永不过期"
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-[11px]">
                                                    <span className="inline-flex items-center gap-1">
                                                        <Gauge className="h-3 w-3 text-muted-foreground" />
                                                        {formatQuota(token.usage)}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="text-destructive hover:text-destructive"
                                                        onClick={() => setDeleteTarget({
                                                            id: token.id,
                                                            key: token.key,
                                                            name: token.name,
                                                        })}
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
                        </div>
                    )}
                </CardContent>
            </Card>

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

// 一行「标签 + 值 + 复制按钮」
function EndpointRow({
    label,
    value,
    hint,
    isPlaceholder = false,
}: {
    label: string;
    value: string;
    hint?: string;
    isPlaceholder?: boolean;
}) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            // 剪贴板不可用时保持原文可选，用户手动复制
        }
    };

    return (
        <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{label}</div>
            <div className="flex items-center gap-2">
                <code
                    className={`min-w-0 flex-1 select-all break-all rounded-md border px-3 py-2 text-xs ${
                        isPlaceholder ? "bg-muted/40 text-muted-foreground" : "bg-muted"
                    }`}
                >
                    {value}
                </code>
                {!isPlaceholder && (
                    <Button type="button" size="sm" variant={copied ? "success" : "outline"} onClick={handleCopy}>
                        <Copy className="h-3.5 w-3.5" />
                        {copied ? "已复制" : "复制"}
                    </Button>
                )}
            </div>
            {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
        </div>
    );
}