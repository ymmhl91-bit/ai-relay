import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Check, Copy, RefreshCw, Sparkles } from "lucide-react";
import { apiClient } from "@/api/client";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import type { ModelSquareChannel, ModelSquareModel } from "@/types";

/**
 * 模型广场（USER_FRONTEND_V2_CONTRACT.md 5.4）
 *
 * 信息层次参考截图：
 *   供应商分类（OpenAI / Anthropic / Google）
 *     └─ 渠道卡片（Codex Pro，显示模型数与起价）
 *          └─ 该渠道下的全部模型与价格（四格：输入 / 输出 / 缓存写入 / 缓存读取）
 *
 * 数据诚实性：上游未配置某项价格时显示「—」，不显示 0.00。
 */

// 元 / 百万 token 格式化。null 表示未配置，与 0 语义完全不同
const formatPrice = (value: number | null): string => {
    if (value === null || !Number.isFinite(value)) {
        return "—";
    }
    // 极小的价格保留 4 位，避免 0.0018 被显示成 0.00
    if (value > 0 && value < 0.01) {
        return `¥${value.toFixed(4)}`;
    }
    return `¥${value.toFixed(2)}`;
};

// 供应商图标底色：用首字母 + 主题色块区分，不引入外部图片
const PROVIDER_STYLES: Record<string, string> = {
    OpenAI: "from-emerald-500/20 to-emerald-500/5 text-emerald-600 dark:text-emerald-400",
    Anthropic: "from-orange-500/20 to-orange-500/5 text-orange-600 dark:text-orange-400",
    Google: "from-blue-500/20 to-blue-500/5 text-blue-600 dark:text-blue-400",
};

const providerStyle = (provider: string): string => {
    return PROVIDER_STYLES[provider]
        || "from-slate-500/20 to-slate-500/5 text-slate-600 dark:text-slate-400";
};

// 一键复制模型 ID
function CopyChip({ value }: { value: string }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            // 剪贴板不可用时保持文本可选，用户手动复制
        }
    };

    return (
        <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title="点击复制模型 ID"
        >
            <code>{value}</code>
            {copied
                ? <Check className="h-3 w-3 text-emerald-500" />
                : <Copy className="h-3 w-3" />}
        </button>
    );
}

// 一个价格格
function PriceCell({ label, value }: { label: string; value: number | null }) {
    return (
        <div>
            <div className="text-[11px] text-muted-foreground">{label}</div>
            <div className={cn(
                "mt-0.5 text-sm font-semibold tabular-nums",
                value === null && "text-muted-foreground/60",
            )}>
                {formatPrice(value)}
            </div>
        </div>
    );
}

// 单个模型卡片
function ModelCard({ model }: { model: ModelSquareModel }) {
    const { pricing } = model;

    return (
        <div className="rounded-lg border bg-card p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
                {/* 模型名不截断：渠道前缀长的名字（如 codebuddy-cn/hy4flash）截断后
                    同前缀模型无法区分，模型广场正是用户挑模型的入口 */}
                <span
                    className="min-w-0 break-all text-sm font-semibold leading-snug"
                    title={model.name}
                >
                    {model.name}
                </span>
                {pricing.billingMode === "request" && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                        按次计费
                    </span>
                )}
            </div>

            <div className="mt-1.5">
                <CopyChip value={model.upstreamId} />
            </div>

            <div className="mt-2.5 text-[11px] text-muted-foreground">
                每 1M tokens · CNY 实付价
            </div>

            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-4">
                <PriceCell label="输入" value={pricing.input} />
                <PriceCell label="输出" value={pricing.output} />
                <PriceCell label="缓存写入" value={pricing.cacheWrite} />
                <PriceCell label="缓存读取" value={pricing.cacheRead} />
            </div>

            {pricing.billingMode === "request" && pricing.request !== null && (
                <div className="mt-2.5 border-t pt-2.5">
                    <PriceCell label="每次请求" value={pricing.request} />
                </div>
            )}
        </div>
    );
}

// 渠道卡片
function ChannelCard({
    channel,
    selected,
    onSelect,
}: {
    channel: ModelSquareChannel;
    selected: boolean;
    onSelect: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onSelect}
            className={cn(
                "relative w-full rounded-xl border p-3.5 text-left transition-all",
                selected
                    ? "border-primary bg-primary/5 shadow-sm ring-1 ring-primary/20"
                    : "border-border bg-card hover:border-primary/40 hover:bg-muted/40",
            )}
        >
            {selected && (
                <span className="absolute right-2.5 top-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-primary">
                    <Check className="h-3 w-3 text-primary-foreground" />
                </span>
            )}

            <div className="pr-7">
                <div className="text-sm font-semibold">{channel.channelName}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {channel.tag}
                </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                <span className="text-muted-foreground">{channel.modelCount} 个模型</span>
                {channel.minInputPrice !== null && (
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                        输入低至 {formatPrice(channel.minInputPrice)}/M
                    </span>
                )}
            </div>
        </button>
    );
}

export function UserModelSquare() {
    const modelsQuery = useQuery({
        queryKey: ["user-models"],
        queryFn: async () => {
            const response = await apiClient.userModels();
            return response.data ?? null;
        },
    });

    const providers = modelsQuery.data?.providers ?? [];

    // 当前选中的供应商；数据到达后默认选第一个
    const [activeProvider, setActiveProvider] = useState<string>("");
    // 当前选中的渠道 ref
    const [activeChannelRef, setActiveChannelRef] = useState<string>("");

    const currentProvider = useMemo(
        () => providers.find((item) => item.provider === activeProvider) || providers[0] || null,
        [providers, activeProvider],
    );

    const currentChannel = useMemo(() => {
        if (!currentProvider) {
            return null;
        }
        return currentProvider.channels.find((item) => item.channelRef === activeChannelRef)
            || currentProvider.channels[0]
            || null;
    }, [currentProvider, activeChannelRef]);

    // 数据到达或切换供应商时，把选中态归位到第一个渠道
    useEffect(() => {
        if (!providers.length) {
            return;
        }
        if (!activeProvider) {
            setActiveProvider(providers[0].provider);
            setActiveChannelRef(providers[0].channels[0]?.channelRef ?? "");
        }
    }, [providers, activeProvider]);

    const handleProviderChange = (provider: string) => {
        setActiveProvider(provider);
        const next = providers.find((item) => item.provider === provider);
        setActiveChannelRef(next?.channels[0]?.channelRef ?? "");
    };

    return (
        <PageContainer
            title="模型广场"
            description="按供应商查看可用模型与价格。点击模型 ID 可复制"
            actions={
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => modelsQuery.refetch()}
                    disabled={modelsQuery.isFetching}
                >
                    <RefreshCw className={cn("h-3.5 w-3.5", modelsQuery.isFetching && "animate-spin")} />
                    刷新
                </Button>
            }
        >
            {modelsQuery.isError && (
                <Alert variant="destructive" className="mb-6">
                    <AlertDescription>
                        {modelsQuery.error instanceof Error
                            ? modelsQuery.error.message
                            : "加载失败，请刷新重试"}
                    </AlertDescription>
                </Alert>
            )}

            {modelsQuery.isLoading ? (
                <p className="py-16 text-center text-sm text-muted-foreground">加载中…</p>
            ) : providers.length === 0 ? (
                <Card>
                    <CardContent className="py-14 text-center">
                        <Sparkles className="mx-auto mb-3 h-8 w-8 text-muted-foreground/40" />
                        <p className="text-sm text-muted-foreground">
                            当前没有可用模型，请联系管理员配置渠道
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-5">
                    {/* 供应商分类 */}
                    <div className="grid gap-2.5 sm:grid-cols-3">
                        {providers.map((provider) => {
                            const selected = provider.provider === currentProvider?.provider;
                            const modelTotal = provider.channels.reduce(
                                (sum, channel) => sum + channel.modelCount,
                                0,
                            );

                            return (
                                <button
                                    key={provider.provider}
                                    type="button"
                                    onClick={() => handleProviderChange(provider.provider)}
                                    className={cn(
                                        "flex items-center gap-3 rounded-xl border p-3 text-left transition-all",
                                        selected
                                            ? "border-primary bg-primary/5 shadow-sm"
                                            : "border-border bg-card hover:border-primary/40",
                                    )}
                                >
                                    <span className={cn(
                                        "flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-br text-sm font-bold",
                                        providerStyle(provider.provider),
                                    )}>
                                        {provider.provider.slice(0, 1)}
                                    </span>
                                    <div className="min-w-0">
                                        <div className="truncate text-sm font-semibold">
                                            {provider.provider}
                                        </div>
                                        <div className="text-[11px] text-muted-foreground">
                                            {provider.channels.length} 个渠道 · {modelTotal} 个模型
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>

                    {/* 渠道列表 */}
                    {currentProvider && (
                        <div>
                            <div className="mb-2 flex items-center justify-between">
                                <h2 className="text-xs font-medium text-muted-foreground">
                                    {currentProvider.provider} 分组
                                </h2>
                                <span className="text-[11px] text-muted-foreground">
                                    选择一个渠道查看模型
                                </span>
                            </div>
                            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                {currentProvider.channels.map((channel) => (
                                    <ChannelCard
                                        key={channel.channelRef}
                                        channel={channel}
                                        selected={channel.channelRef === currentChannel?.channelRef}
                                        onSelect={() => setActiveChannelRef(channel.channelRef)}
                                    />
                                ))}
                            </div>
                        </div>
                    )}

                    {/* 选中渠道的模型与价格 */}
                    {currentChannel && (
                        <Card>
                            <CardContent className="pt-4">
                                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <span className="h-2 w-2 rounded-full bg-primary" />
                                        <span className="text-sm font-semibold">
                                            {currentChannel.channelName}
                                        </span>
                                        <span className="text-[11px] text-muted-foreground">
                                            · {currentChannel.modelCount} 个模型
                                        </span>
                                    </div>
                                    <Button size="sm" asChild>
                                        <Link to={`/user/tokens/new?channel=${currentChannel.channelRef}`}>
                                            用这个供应商创建 Key
                                        </Link>
                                    </Button>
                                </div>

                                <div className="mb-3 rounded-md bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                                    单位为「每 1M tokens 的实付价（人民币）」。缓存写入 / 读取价来自上游配置，
                                    实际计费按写读折中价结算；上游未提供的项显示为「—」。
                                </div>

                                <div className="grid gap-2.5 sm:grid-cols-2">
                                    {currentChannel.models.map((model) => (
                                        <ModelCard key={model.name} model={model} />
                                    ))}
                                </div>
                            </CardContent>
                        </Card>
                    )}
                </div>
            )}
        </PageContainer>
    );
}