import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, Coins, Hash, ArrowDownToLine, ArrowUpFromLine, Database, Gauge } from "lucide-react";
import { apiClient } from "@/api/client";
import { formatQuota } from "@/lib/user-quota";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { QuotaStrip } from "@/components/layout/UserLayout";

/**
 * 仪表盘（USER_FRONTEND_V2_CONTRACT.md 5.3）
 *
 * 三个维度：总览 / 按 Key / 按模型。
 *
 * 数据诚实性：
 * - 缓存只有「命中 tokens」一栏，不伪造「写入 / 读取」的拆分（上游不给）。
 * - 命中率在 promptTokens 为 0 时显示「—」，不显示 0%。
 * - 花费用原始单位换算成元显示，与 Key 页口径一致。
 */

const formatTokens = (value: number): string => {
    if (!Number.isFinite(value)) {
        return "—";
    }
    return value.toLocaleString("zh-CN");
};

const formatPercent = (value: number | null): string => {
    if (value === null || !Number.isFinite(value)) {
        return "—";
    }
    return `${(value * 100).toFixed(1)}%`;
};

type SortDirection = "asc" | "desc";

type SortableField =
    | "requestCount"
    | "promptTokens"
    | "completionTokens"
    | "cachedTokens"
    | "costRaw";

// 简易排序：只对数值列生效，点击同一列切换升降序。
// 泛型用 Record<string, number> 而非 unknown，避免取值时反复断言
function useSortable<T extends object>(rows: T[], initial: SortableField) {
    const [field, setField] = useState<SortableField>(initial);
    const [direction, setDirection] = useState<SortDirection>("desc");

    const sorted = useMemo(() => {
        const copy = [...rows];
        copy.sort((a, b) => {
            const left = Number((a as Record<string, unknown>)[field]) || 0;
            const right = Number((b as Record<string, unknown>)[field]) || 0;
            return direction === "desc" ? right - left : left - right;
        });
        return copy;
    }, [rows, field, direction]);

    const toggle = (nextField: SortableField) => {
        if (nextField === field) {
            setDirection((prev) => (prev === "desc" ? "asc" : "desc"));
            return;
        }
        setField(nextField);
        setDirection("desc");
    };

    return { sorted, field, direction, toggle };
}

// 可点击的表头
function SortableHead({
    label,
    field,
    activeField,
    direction,
    onToggle,
    align = "right",
}: {
    label: string;
    field: SortableField;
    activeField: SortableField;
    direction: SortDirection;
    onToggle: (field: SortableField) => void;
    align?: "left" | "right";
}) {
    const isActive = field === activeField;

    return (
        <TableHead className={align === "right" ? "text-right" : undefined}>
            <button
                type="button"
                onClick={() => onToggle(field)}
                className={cn(
                    "inline-flex items-center gap-1 transition-colors hover:text-foreground",
                    isActive ? "font-semibold text-foreground" : "text-muted-foreground",
                    align === "right" && "flex-row-reverse",
                )}
            >
                {label}
                {isActive
                    ? (direction === "desc"
                        ? <ArrowDown className="h-3 w-3" />
                        : <ArrowUp className="h-3 w-3" />)
                    : null}
            </button>
        </TableHead>
    );
}

// 指标卡片
function MetricCard({
    icon: Icon,
    label,
    value,
    hint,
}: {
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    value: string;
    hint?: string;
}) {
    return (
        <Card>
            <CardContent className="pt-4">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                </div>
                <div className="mt-1.5 text-xl font-semibold tracking-tight">{value}</div>
                {hint && <div className="mt-0.5 text-[11px] text-muted-foreground">{hint}</div>}
            </CardContent>
        </Card>
    );
}

export function UserDashboard() {
    const dashboardQuery = useQuery({
        queryKey: ["user-dashboard"],
        queryFn: async () => {
            const response = await apiClient.userDashboard();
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

    const data = dashboardQuery.data;
    const totals = data?.totals;
    const byKey = data?.byKey ?? [];
    const byModel = data?.byModel ?? [];

    const keySort = useSortable(byKey, "costRaw");
    const modelSort = useSortable(byModel, "costRaw");

    const isEmpty = (totals?.requestCount ?? 0) === 0;

    return (
        <PageContainer
            title="仪表盘"
            description="你的用量总览。数据来自中转站记录的每一次请求"
        >
            {/* 额度概览 */}
            {usageQuery.data && (
                <div className="mb-6">
                    <QuotaStrip
                        quotaTotal={usageQuery.data.quotaTotal}
                        usedTotal={usageQuery.data.usedTotal}
                        remaining={usageQuery.data.remaining}
                    />
                </div>
            )}

            {dashboardQuery.isError && (
                <Alert variant="destructive" className="mb-6">
                    <AlertDescription>
                        {dashboardQuery.error instanceof Error
                            ? dashboardQuery.error.message
                            : "加载失败，请刷新重试"}
                    </AlertDescription>
                </Alert>
            )}

            {/* 总览指标 */}
            <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <MetricCard
                    icon={Coins}
                    label="总花费"
                    value={totals ? formatQuota(totals.costRaw) : "…"}
                    hint="按每次请求实际计费累加"
                />
                <MetricCard
                    icon={Hash}
                    label="请求数"
                    value={totals ? formatTokens(totals.requestCount) : "…"}
                    hint="包含成功与失败的请求"
                />
                <MetricCard
                    icon={ArrowDownToLine}
                    label="输入 tokens"
                    value={totals ? formatTokens(totals.promptTokens) : "…"}
                />
                <MetricCard
                    icon={ArrowUpFromLine}
                    label="输出 tokens"
                    value={totals ? formatTokens(totals.completionTokens) : "…"}
                />
                <MetricCard
                    icon={Database}
                    label="缓存命中 tokens"
                    value={totals ? formatTokens(totals.cachedTokens) : "…"}
                    hint="上游未返回时不计入，不补 0"
                />
                <MetricCard
                    icon={Gauge}
                    label="缓存命中率"
                    value={totals ? formatPercent(totals.cacheHitRate) : "…"}
                    hint="命中 tokens ÷ 输入 tokens"
                />
            </div>

            {dashboardQuery.isLoading ? (
                <p className="py-10 text-center text-sm text-muted-foreground">加载中…</p>
            ) : isEmpty ? (
                <Card>
                    <CardContent className="py-12 text-center">
                        <p className="text-sm text-muted-foreground">
                            还没有请求记录，去创建 Key 开始使用
                        </p>
                        <Button className="mt-4" asChild>
                            <Link to="/user/tokens/new">创建 Key</Link>
                        </Button>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-6">
                    {/* 按 Key */}
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base">按 Key 统计</CardTitle>
                        </CardHeader>
                        <CardContent>
                            {byKey.length === 0 ? (
                                <p className="py-6 text-center text-sm text-muted-foreground">
                                    暂无数据
                                </p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>名称</TableHead>
                                                <TableHead>Key</TableHead>
                                                <SortableHead
                                                    label="请求数"
                                                    field="requestCount"
                                                    activeField={keySort.field}
                                                    direction={keySort.direction}
                                                    onToggle={keySort.toggle}
                                                />
                                                <SortableHead
                                                    label="输入"
                                                    field="promptTokens"
                                                    activeField={keySort.field}
                                                    direction={keySort.direction}
                                                    onToggle={keySort.toggle}
                                                />
                                                <SortableHead
                                                    label="输出"
                                                    field="completionTokens"
                                                    activeField={keySort.field}
                                                    direction={keySort.direction}
                                                    onToggle={keySort.toggle}
                                                />
                                                <SortableHead
                                                    label="缓存命中"
                                                    field="cachedTokens"
                                                    activeField={keySort.field}
                                                    direction={keySort.direction}
                                                    onToggle={keySort.toggle}
                                                />
                                                <SortableHead
                                                    label="花费"
                                                    field="costRaw"
                                                    activeField={keySort.field}
                                                    direction={keySort.direction}
                                                    onToggle={keySort.toggle}
                                                />
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {keySort.sorted.map((row, index) => (
                                                <TableRow key={`${row.tokenId ?? "deleted"}-${row.maskedKey}-${index}`}>
                                                    <TableCell className="font-medium">
                                                        {row.name}
                                                        {row.tokenId === null && (
                                                            <span className="ml-1.5 text-[11px] text-muted-foreground">
                                                                （已删除）
                                                            </span>
                                                        )}
                                                    </TableCell>
                                                    <TableCell>
                                                        <code className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                                                            {row.maskedKey}
                                                        </code>
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.requestCount)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.promptTokens)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.completionTokens)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.cachedTokens)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums font-medium">
                                                        {formatQuota(row.costRaw)}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </CardContent>
                    </Card>

                    {/* 按模型 */}
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base">按模型统计</CardTitle>
                        </CardHeader>
                        <CardContent>
                            {byModel.length === 0 ? (
                                <p className="py-6 text-center text-sm text-muted-foreground">
                                    暂无数据
                                </p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>模型</TableHead>
                                                <SortableHead
                                                    label="请求数"
                                                    field="requestCount"
                                                    activeField={modelSort.field}
                                                    direction={modelSort.direction}
                                                    onToggle={modelSort.toggle}
                                                />
                                                <SortableHead
                                                    label="输入"
                                                    field="promptTokens"
                                                    activeField={modelSort.field}
                                                    direction={modelSort.direction}
                                                    onToggle={modelSort.toggle}
                                                />
                                                <SortableHead
                                                    label="输出"
                                                    field="completionTokens"
                                                    activeField={modelSort.field}
                                                    direction={modelSort.direction}
                                                    onToggle={modelSort.toggle}
                                                />
                                                <SortableHead
                                                    label="缓存命中"
                                                    field="cachedTokens"
                                                    activeField={modelSort.field}
                                                    direction={modelSort.direction}
                                                    onToggle={modelSort.toggle}
                                                />
                                                <SortableHead
                                                    label="花费"
                                                    field="costRaw"
                                                    activeField={modelSort.field}
                                                    direction={modelSort.direction}
                                                    onToggle={modelSort.toggle}
                                                />
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {modelSort.sorted.map((row) => (
                                                <TableRow key={row.model}>
                                                    <TableCell>
                                                        <code className="text-xs">{row.model}</code>
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.requestCount)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.promptTokens)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.completionTokens)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {formatTokens(row.cachedTokens)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums font-medium">
                                                        {formatQuota(row.costRaw)}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>
            )}
        </PageContainer>
    );
}