import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, Check, Copy, KeyRound } from "lucide-react";
import { apiClient } from "@/api/client";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useToast } from "@/components/ui/use-toast";
import { type CreatedUserToken } from "@/types";

/**
 * 创建 Key（USER_FRONTEND_V2_CONTRACT.md 5.5）
 *
 * 五个区块：基础 / 供应商（单选）/ 模型（多选）/ 限额（三个窗口）/ 有效期。
 *
 * 关键约定：
 * - 供应商单选：一个 Key 只能绑定一个供应商（契约 1.3）。
 *   传给后端的是 channelRef（不可逆短摘要），不是渠道标识本身。
 * - 模型一个都不选 = 不限制，会明确提示，不是错误。
 * - 限额留空或填 0 = 不限，单位是元，提交前换算成原始单位。
 */

// 元 → 原始计费单位（1 元 = 1e9）
const yuanToRaw = (yuan: string): number | null => {
    const trimmed = yuan.trim();
    if (!trimmed) {
        return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return null;
    }
    return Math.round(parsed * 1e9);
};

// 有效期预设（天）；null = 永不过期
const EXPIRY_PRESETS: Array<{ label: string; days: number | null }> = [
    { label: "永不过期", days: null },
    { label: "7 天", days: 7 },
    { label: "30 天", days: 30 },
    { label: "90 天", days: 90 },
];

const buildExpiresAt = (days: number | null): string | null => {
    if (days === null) {
        return null;
    }
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
};

export function UserTokenCreate() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { addToast } = useToast();
    const [searchParams] = useSearchParams();

    // 基础
    const [name, setName] = useState("");
    // 供应商（存 channelRef）
    const [channelRef, setChannelRef] = useState("");
    // 模型白名单（存模型名）
    const [selectedModels, setSelectedModels] = useState<string[]>([]);
    // 限额（填的是元，字符串便于「留空」表达）
    const [limit5h, setLimit5h] = useState("");
    const [limit1d, setLimit1d] = useState("");
    const [limit7d, setLimit7d] = useState("");
    // 有效期：预设天数 or 自定义
    const [expiryDays, setExpiryDays] = useState<number | null>(null);
    const [customExpiry, setCustomExpiry] = useState("");

    const [error, setError] = useState("");
    const [created, setCreated] = useState<CreatedUserToken | null>(null);
    const [copied, setCopied] = useState(false);

    const modelsQuery = useQuery({
        queryKey: ["user-models"],
        queryFn: async () => {
            const response = await apiClient.userModels();
            return response.data ?? null;
        },
    });

    const usageQuery = useQuery({
        queryKey: ["user-usage"],
        queryFn: async () => {
            const response = await apiClient.userUsage();
            return response.data ?? null;
        },
    });

    const tokensQuery = useQuery({
        queryKey: ["user-tokens"],
        queryFn: async () => {
            const response = await apiClient.listUserTokens();
            return response.data ?? [];
        },
    });

    // 渠道是扁平列表，同时带上供应商名（同一个渠道可能挂在某个供应商分类下）
    const flatChannels = useMemo(() => {
        const providers = modelsQuery.data?.providers ?? [];
        return providers.flatMap((provider) =>
            provider.channels.map((channel) => ({
                ...channel,
                provider: provider.provider,
            })),
        );
    }, [modelsQuery.data]);

    // 初始选中：URL 带的 channel（从模型广场跳过来）优先，否则第一个
    useEffect(() => {
        if (channelRef || flatChannels.length === 0) {
            return;
        }
        const fromQuery = searchParams.get("channel");
        const matched = fromQuery
            ? flatChannels.find((channel) => channel.channelRef === fromQuery)
            : null;
        setChannelRef(matched?.channelRef ?? flatChannels[0].channelRef);
    }, [flatChannels, channelRef, searchParams]);

    const activeChannel = useMemo(
        () => flatChannels.find((channel) => channel.channelRef === channelRef) || null,
        [flatChannels, channelRef],
    );

    // 切换供应商时清空已选模型：不同渠道的模型集合不同，留着旧选择会提交失败
    const handleChannelChange = (nextRef: string) => {
        if (nextRef === channelRef) {
            return;
        }
        setChannelRef(nextRef);
        setSelectedModels([]);
    };

    const toggleModel = (modelName: string) => {
        setSelectedModels((prev) =>
            prev.includes(modelName)
                ? prev.filter((item) => item !== modelName)
                : [...prev, modelName],
        );
    };

    const selectAllModels = () => {
        setSelectedModels(activeChannel?.models.map((model) => model.name) ?? []);
    };

    const clearModels = () => {
        setSelectedModels([]);
    };

    const createMutation = useMutation({
        mutationFn: async () => {
            const trimmedName = name.trim();
            if (!trimmedName) {
                throw new Error("请填写 Key 名称");
            }
            if (!channelRef) {
                throw new Error("请选择一个供应商");
            }

            const raw5h = yuanToRaw(limit5h);
            const raw1d = yuanToRaw(limit1d);
            const raw7d = yuanToRaw(limit7d);

            // 自定义到期时间必须晚于当前
            let expiresAt: string | null;
            if (expiryDays === -1) {
                if (!customExpiry) {
                    throw new Error("请选择到期时间");
                }
                const parsed = Date.parse(customExpiry);
                if (!Number.isFinite(parsed) || parsed <= Date.now()) {
                    throw new Error("到期时间必须晚于当前时间");
                }
                expiresAt = new Date(parsed).toISOString();
            } else {
                expiresAt = buildExpiresAt(expiryDays);
            }

            const response = await apiClient.createUserToken({
                name: trimmedName,
                channelRef,
                modelWhitelist: selectedModels,
                limit5h: raw5h ?? undefined,
                limit1d: raw1d ?? undefined,
                limit7d: raw7d ?? undefined,
                expiresAt,
            });

            if (!response.data) {
                throw new Error(response.message || "创建失败，请稍后重试");
            }

            return response.data;
        },
        onSuccess: (data) => {
            setError("");
            setCopied(false);
            setCreated(data);
            queryClient.invalidateQueries({ queryKey: ["user-tokens"] });
            queryClient.invalidateQueries({ queryKey: ["user-usage"] });
            queryClient.invalidateQueries({ queryKey: ["user-dashboard"] });
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "创建失败，请稍后重试");
        },
    });

    const handleCopyKey = async () => {
        if (!created) {
            return;
        }
        try {
            await navigator.clipboard.writeText(created.key);
            setCopied(true);
            addToast("完整 Key 已复制到剪贴板", "success");
        } catch {
            addToast("复制失败，请手动选中复制", "warning");
        }
    };

    const reachedLimit = (tokensQuery.data?.length ?? 0) >= 5;

    return (
        <PageContainer
            title="创建 Key"
            description="选择供应商、限定模型、设置限额与有效期"
            actions={
                <Button variant="outline" size="sm" asChild>
                    <Link to="/user/tokens">
                        <ArrowLeft className="h-3.5 w-3.5" />
                        返回列表
                    </Link>
                </Button>
            }
        >
            {reachedLimit && (
                <Alert className="mb-5">
                    <AlertDescription>
                        已达上限（每个账号最多 5 个 Key）。删除旧 Key 后可再创建。
                    </AlertDescription>
                </Alert>
            )}

            <div className="space-y-4">
                {/* 1. 基础 */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <KeyRound className="h-4 w-4" />
                            基础信息
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        <Label htmlFor="keyName">Key 名称</Label>
                        <Input
                            id="keyName"
                            type="text"
                            placeholder="例如：我的笔记本"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={32}
                        />
                        <p className="text-[11px] text-muted-foreground">
                            仅用于你自己区分用途，不会影响使用
                        </p>
                    </CardContent>
                </Card>

                {/* 2. 供应商（单选） */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-base">供应商</CardTitle>
                        <CardDescription>
                            每个 Key 只能选择一个供应商，不同供应商的模型和价格不同
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        {modelsQuery.isLoading ? (
                            <p className="py-6 text-center text-sm text-muted-foreground">加载中…</p>
                        ) : flatChannels.length === 0 ? (
                            <p className="py-6 text-center text-sm text-muted-foreground">
                                当前没有可用供应商，请联系管理员
                            </p>
                        ) : (
                            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                {flatChannels.map((channel) => {
                                    const selected = channel.channelRef === channelRef;
                                    return (
                                        <button
                                            key={channel.channelRef}
                                            type="button"
                                            onClick={() => handleChannelChange(channel.channelRef)}
                                            className={cn(
                                                "relative rounded-lg border p-3 text-left transition-all",
                                                selected
                                                    ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                                                    : "border-border hover:border-primary/40 hover:bg-muted/40",
                                            )}
                                        >
                                            {selected && (
                                                <span className="absolute right-2 top-2 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-primary">
                                                    <Check className="h-2.5 w-2.5 text-primary-foreground" />
                                                </span>
                                            )}
                                            <div className="pr-6 text-sm font-medium">
                                                {channel.channelName}
                                            </div>
                                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                                                {channel.provider} · {channel.modelCount} 个模型
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </CardContent>
                </Card>

                {/* 3. 模型（多选） */}
                <Card>
                    <CardHeader className="pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <CardTitle className="text-base">可用模型</CardTitle>
                            {activeChannel && (
                                <div className="flex gap-1.5">
                                    <Button type="button" size="sm" variant="outline" onClick={selectAllModels}>
                                        全选
                                    </Button>
                                    <Button type="button" size="sm" variant="outline" onClick={clearModels}>
                                        清空
                                    </Button>
                                </div>
                            )}
                        </div>
                        <CardDescription>
                            勾选这个 Key 可以使用的模型。一个都不勾表示不限制
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        {!activeChannel ? (
                            <p className="py-6 text-center text-sm text-muted-foreground">
                                请先选择一个供应商
                            </p>
                        ) : (
                            <>
                                <div className="grid gap-2 sm:grid-cols-2">
                                    {activeChannel.models.map((model) => {
                                        const checked = selectedModels.includes(model.name);
                                        return (
                                            <label
                                                key={model.name}
                                                className={cn(
                                                    "flex cursor-pointer items-center gap-2.5 rounded-lg border p-2.5 transition-colors",
                                                    checked
                                                        ? "border-primary/40 bg-primary/5"
                                                        : "border-border hover:bg-muted/40",
                                                )}
                                            >
                                                <input
                                                    type="checkbox"
                                                    className="h-3.5 w-3.5 accent-primary"
                                                    checked={checked}
                                                    onChange={() => toggleModel(model.name)}
                                                />
                                                <div className="min-w-0 flex-1">
                                                    <div className="truncate text-xs font-medium">
                                                        {model.name}
                                                    </div>
                                                    <div className="text-[10px] text-muted-foreground">
                                                        输入 {model.pricing.input === null ? "—" : `¥${model.pricing.input}`}/M
                                                        {" · "}
                                                        输出 {model.pricing.output === null ? "—" : `¥${model.pricing.output}`}/M
                                                    </div>
                                                </div>
                                            </label>
                                        );
                                    })}
                                </div>

                                <div className="mt-3 flex items-center gap-2">
                                    <Badge variant={selectedModels.length > 0 ? "secondary" : "outline"}>
                                        已选 {selectedModels.length} / {activeChannel.models.length}
                                    </Badge>
                                    {selectedModels.length === 0 && (
                                        <span className="text-[11px] text-muted-foreground">
                                            不选 = 不限制模型
                                        </span>
                                    )}
                                </div>
                            </>
                        )}
                    </CardContent>
                </Card>

                {/* 4. 限额 */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-base">消费限额</CardTitle>
                        <CardDescription>
                            滚动窗口内的花费上限，超了就返回 429。留空或填 0 表示不限
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <div className="grid gap-3 sm:grid-cols-3">
                            <div className="space-y-1.5">
                                <Label htmlFor="limit5h" className="text-xs">5 小时限额（元）</Label>
                                <Input
                                    id="limit5h"
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    placeholder="不限"
                                    value={limit5h}
                                    onChange={(e) => setLimit5h(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="limit1d" className="text-xs">1 日限额（元）</Label>
                                <Input
                                    id="limit1d"
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    placeholder="不限"
                                    value={limit1d}
                                    onChange={(e) => setLimit1d(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="limit7d" className="text-xs">7 日限额（元）</Label>
                                <Input
                                    id="limit7d"
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    placeholder="不限"
                                    value={limit7d}
                                    onChange={(e) => setLimit7d(e.target.value)}
                                />
                            </div>
                        </div>
                        <p className="mt-2 text-[11px] text-muted-foreground">
                            窗口统计来自请求日志，按实际计费金额累计
                        </p>
                    </CardContent>
                </Card>

                {/* 5. 有效期 */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-base">有效期</CardTitle>
                        <CardDescription>
                            到期后该 Key 自动失效，并在你下次打开列表时清理掉
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <div className="flex flex-wrap gap-2">
                            {EXPIRY_PRESETS.map((preset) => (
                                <button
                                    key={preset.label}
                                    type="button"
                                    onClick={() => setExpiryDays(preset.days)}
                                    className={cn(
                                        "rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                                        expiryDays === preset.days
                                            ? "border-primary bg-primary text-primary-foreground"
                                            : "border-border text-muted-foreground hover:bg-muted",
                                    )}
                                >
                                    {preset.label}
                                </button>
                            ))}
                            <button
                                type="button"
                                onClick={() => setExpiryDays(-1)}
                                className={cn(
                                    "rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                                    expiryDays === -1
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border text-muted-foreground hover:bg-muted",
                                )}
                            >
                                自定义
                            </button>
                        </div>

                        {expiryDays === -1 && (
                            <div className="mt-3 space-y-1.5">
                                <Label htmlFor="customExpiry" className="text-xs">到期时间</Label>
                                <Input
                                    id="customExpiry"
                                    type="datetime-local"
                                    value={customExpiry}
                                    onChange={(e) => setCustomExpiry(e.target.value)}
                                />
                                <p className="text-[11px] text-muted-foreground">
                                    必须晚于当前时间
                                </p>
                            </div>
                        )}
                    </CardContent>
                </Card>

                {error && (
                    <Alert variant="destructive">
                        <AlertDescription>{error}</AlertDescription>
                    </Alert>
                )}

                <div className="flex flex-wrap items-center gap-2 pb-6">
                    <Button
                        onClick={() => createMutation.mutate()}
                        disabled={createMutation.isPending || reachedLimit}
                    >
                        {createMutation.isPending ? "创建中…" : "创建 Key"}
                    </Button>
                    <Button variant="outline" asChild>
                        <Link to="/user/tokens">取消</Link>
                    </Button>
                    {usageQuery.data && (
                        <span className="text-[11px] text-muted-foreground">
                            该 Key 将共享账号总额度（剩余 ¥
                            {(Math.max(0, usageQuery.data.remaining) / 1e9).toFixed(2)}）
                        </span>
                    )}
                </div>
            </div>

            {/* 创建成功：完整 Key 只显示一次 */}
            <Dialog
                open={created !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setCreated(null);
                        setCopied(false);
                        navigate("/user/tokens");
                    }
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Key 创建成功</DialogTitle>
                        <DialogDescription>
                            「{created?.name}」已创建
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
                            {created?.key}
                        </code>
                        <Button type="button" variant={copied ? "success" : "default"} onClick={handleCopyKey}>
                            <Copy className="h-4 w-4" />
                            {copied ? "已复制" : "复制"}
                        </Button>
                    </div>

                    <div className="rounded-md border bg-muted/40 p-3 text-xs leading-relaxed">
                        <div className="mb-1 font-medium">接口地址填这个</div>
                        <code className="select-all break-all">
                            {window.location.origin}/v1
                        </code>
                        <div className="mt-1.5 text-muted-foreground">
                            Key 与地址都填好后就能用了。地址末尾的 /v1 若与客户端自带的重复，只填域名即可。
                        </div>
                    </div>

                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                                setCreated(null);
                                setCopied(false);
                                navigate("/user/tokens");
                            }}
                        >
                            我已保存，返回列表
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </PageContainer>
    );
}