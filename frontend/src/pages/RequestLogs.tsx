import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ScrollText, Trash2, Save } from "lucide-react";
import { apiClient } from "@/api/client";
import { type AdminLogFilters, type AdminRequestLog } from "@/types";
import { formatQuota } from "@/lib/user-quota";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";

// 管理员请求日志页：筛选、统计、TSV 复制、清理与保留策略配置
export function RequestLogs() {
    const queryClient = useQueryClient();
    const { addToast } = useToast();
    const [userId, setUserId] = useState("");
    const [model, setModel] = useState("");
    const [status, setStatus] = useState("");
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [filters, setFilters] = useState<AdminLogFilters>({ limit: 500, offset: 0 });
    const [retentionDays, setRetentionDays] = useState("");
    const [cleanupBefore, setCleanupBefore] = useState("");
    const [cleanupAll, setCleanupAll] = useState(false);
    const [cleanupOpen, setCleanupOpen] = useState(false);
    const [filterError, setFilterError] = useState("");

    const usersQuery = useQuery({
        queryKey: ["admin-users-for-logs"],
        queryFn: async () => (await apiClient.listAdminUsers({ limit: 200, offset: 0 })).data?.items ?? [],
    });
    const logsQuery = useQuery({
        queryKey: ["admin-logs", filters],
        queryFn: async () => (await apiClient.listAdminLogs({ ...filters, limit: 500, offset: 0 })).data ?? { total: 0, items: [] },
    });
    const statsQuery = useQuery({
        queryKey: ["admin-log-stats", filters.from, filters.to],
        queryFn: async () => (await apiClient.getAdminLogStats({ from: filters.from, to: filters.to })).data ?? null,
    });
    const retentionQuery = useQuery({
        queryKey: ["admin-log-retention"],
        queryFn: async () => (await apiClient.getAdminLogRetention()).data ?? { days: 90 },
    });
    const logs = logsQuery.data?.items ?? [];
    const stats = statsQuery.data;
    const users = usersQuery.data ?? [];

    useEffect(() => {
        if (retentionQuery.data) {
            setRetentionDays(String(retentionQuery.data.days));
        }
    }, [retentionQuery.data?.days]);

    const applyFilters = () => {
        if (from && to && from > to) {
            setFilterError("开始日期不能晚于结束日期");
            return;
        }
        setFilterError("");
        setFilters({ userId: userId || undefined, model: model.trim() || undefined, status: status || undefined, from: from || undefined, to: to || undefined, limit: 500, offset: 0 });
    };
    const clearFilters = () => {
        setUserId(""); setModel(""); setStatus(""); setFrom(""); setTo(""); setFilterError("");
        setFilters({ limit: 500, offset: 0 });
    };

    const retentionMutation = useMutation({
        mutationFn: (days: number) => apiClient.saveAdminLogRetention(days),
        onSuccess: () => {
            addToast("日志保留天数已保存", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-log-retention"] });
        },
        onError: (error) => addToast(error instanceof Error ? error.message : "保存失败", "error"),
    });
    const cleanupMutation = useMutation({
        mutationFn: () => apiClient.cleanupAdminLogs(cleanupAll ? { all: true } : { before: cleanupBefore }),
        onSuccess: (response) => {
            addToast(`已清理 ${response.data?.deleted ?? 0} 条日志`, "success");
            setCleanupOpen(false);
            setCleanupAll(false);
            queryClient.invalidateQueries({ queryKey: ["admin-logs"] });
            queryClient.invalidateQueries({ queryKey: ["admin-log-stats"] });
        },
        onError: (error) => addToast(error instanceof Error ? error.message : "清理失败", "error"),
    });

    const visibleCount = logs.length;
    const summary = stats;
    const copyLogs = async () => {
        if (logs.length === 0) {
            addToast("当前没有可复制的日志", "warning");
            return;
        }
        const columns = ["时间", "用户", "Key", "模型", "输入", "输出", "缓存", "命中率", "花费(元)", "耗时(ms)", "状态"];
        const rows = logs.map((item) => [
            item.createdAt, item.userEmail || "系统", item.apiKey, item.model,
            nullable(item.promptTokens), nullable(item.completionTokens), item.cachedTokens === null ? "上游未提供" : nullable(item.cachedTokens),
            hitRate(item), (item.costRaw / 1e9).toFixed(6), nullable(item.latencyMs), String(item.status),
        ]);
        try {
            await navigator.clipboard.writeText([columns, ...rows].map((row) => row.map(tsvCell).join("\t")).join("\n"));
            addToast(`已复制 ${logs.length} 条日志（当前加载最多 500 条）`, "success");
        } catch {
            addToast("复制失败，请检查浏览器剪贴板权限", "error");
        }
    };

    return (
        <PageContainer title="请求日志" description="筛选请求元数据、查看用量统计并管理日志保留策略"
            actions={<><Button variant="outline" onClick={copyLogs}><Copy className="h-4 w-4" />复制日志</Button><Button variant="destructive" onClick={() => { setCleanupAll(false); setCleanupOpen(true); }}><Trash2 className="h-4 w-4" />清理</Button></>}>
            <Card className="mb-5">
                <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
                    <div className="space-y-1"><Label htmlFor="filter-user">用户</Label><Select id="filter-user" value={userId} onChange={(event) => setUserId(event.target.value)}><option value="">全部用户</option>{users.map((user) => <option key={user.id} value={user.id}>{user.email}</option>)}</Select></div>
                    <div className="space-y-1"><Label htmlFor="filter-model">模型</Label><Input id="filter-model" value={model} onChange={(event) => setModel(event.target.value)} placeholder="模型名" /></div>
                    <div className="space-y-1"><Label htmlFor="filter-status">状态码</Label><Select id="filter-status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">全部状态</option><option value="200">200 成功</option><option value="400">400</option><option value="401">401</option><option value="429">429</option><option value="500">500</option></Select></div>
                    <div className="space-y-1"><Label htmlFor="filter-from">开始日期</Label><Input id="filter-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></div>
                    <div className="space-y-1"><Label htmlFor="filter-to">结束日期</Label><Input id="filter-to" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></div>
                    <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-5">
                        <Button onClick={applyFilters}>应用筛选</Button><Button variant="outline" onClick={clearFilters}>清空</Button>
                        <span className="ml-auto text-sm text-muted-foreground">当前条件下已加载 {visibleCount} 条 / 共 {logsQuery.data?.total ?? 0} 条（最多 500 条）</span>
                    </div>
                    {filterError && <div className="sm:col-span-2 lg:col-span-5"><Alert variant="destructive"><AlertDescription>{filterError}</AlertDescription></Alert></div>}
                </CardContent>
            </Card>

            <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <StatCard title="总请求" value={(summary?.totalRequests ?? 0).toLocaleString("zh-CN")} />
                <StatCard title="成功率" value={summary && summary.totalRequests ? `${(summary.successRequests / summary.totalRequests * 100).toFixed(1)}%` : "—"} />
                <StatCard title="总 Token" value={summary ? (summary.promptTokens + summary.completionTokens).toLocaleString("zh-CN") : "—"} />
                <StatCard title="缓存命中率" value={summary?.cacheHitRate == null ? "—" : `${(summary.cacheHitRate * 100).toFixed(1)}%`} />
                <StatCard title="上游支持率" value={summary?.cacheSupport.totalRequests ? `${(summary.cacheSupport.supportedRequests / summary.cacheSupport.totalRequests * 100).toFixed(1)}%` : "—"} detail={summary?.cacheSupport.note} />
            </div>

            <Card className="mb-5">
                <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><ScrollText className="h-4 w-4" />日志记录</CardTitle></CardHeader>
                <CardContent className="p-0">
                    {logsQuery.isLoading ? <div className="p-8 text-center text-sm text-muted-foreground">日志加载中…</div>
                        : logsQuery.isError ? <div className="p-4"><Alert variant="destructive"><AlertDescription>{logsQuery.error instanceof Error ? logsQuery.error.message : "日志加载失败"}</AlertDescription></Alert></div>
                            : logs.length === 0 ? <div className="p-8 text-center text-sm text-muted-foreground">当前筛选条件下没有日志</div>
                                : <Table><TableHeader><TableRow>
                                    <TableHead>时间</TableHead><TableHead>用户</TableHead><TableHead>Key（打码）</TableHead><TableHead>模型</TableHead><TableHead>输入</TableHead><TableHead>输出</TableHead><TableHead>缓存</TableHead><TableHead>命中率</TableHead><TableHead>花费</TableHead><TableHead>耗时</TableHead><TableHead>状态</TableHead>
                                </TableRow></TableHeader><TableBody>{logs.map((log) => <LogRow key={log.id} log={log} />)}</TableBody></Table>}
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="pb-3"><CardTitle className="text-base">日志保留设置</CardTitle></CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="space-y-1"><Label htmlFor="retention-days">保留天数（0 表示永久保留）</Label><Input id="retention-days" type="number" min={0} step={1} value={retentionDays} onChange={(event) => setRetentionDays(event.target.value)} onFocus={() => { if (retentionQuery.data) setRetentionDays(String(retentionQuery.data.days)); }} /></div>
                    <Button disabled={retentionMutation.isPending || !/^\d+$/.test(retentionDays)} onClick={() => retentionMutation.mutate(Number(retentionDays))}><Save className="h-4 w-4" />{retentionMutation.isPending ? "保存中…" : "保存保留策略"}</Button>
                    {retentionQuery.isError && <span className="text-sm text-muted-foreground">读取保留策略失败，可输入新值保存</span>}
                </CardContent>
            </Card>

            <Dialog open={cleanupOpen} onOpenChange={setCleanupOpen}>
                <DialogContent><DialogHeader><DialogTitle>清理请求日志</DialogTitle><DialogDescription>按指定日期清理该日期之前的日志；清空全部日志无法撤销。</DialogDescription></DialogHeader>
                    <div className="space-y-4">
                        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cleanupAll} onChange={(event) => setCleanupAll(event.target.checked)} />清空全部日志（需谨慎确认）</label>
                        {!cleanupAll && <div className="space-y-1"><Label htmlFor="cleanup-before">删除此日期之前的日志</Label><Input id="cleanup-before" type="date" value={cleanupBefore} onChange={(event) => setCleanupBefore(event.target.value)} required /></div>}
                    </div>
                    <DialogFooter><Button variant="outline" onClick={() => setCleanupOpen(false)}>取消</Button><Button variant="destructive" disabled={cleanupMutation.isPending || (!cleanupAll && !cleanupBefore)} onClick={() => cleanupMutation.mutate()}>{cleanupAll ? "确认清空全部" : "确认清理"}</Button></DialogFooter>
                </DialogContent>
            </Dialog>
        </PageContainer>
    );
}

function LogRow({ log }: { log: AdminRequestLog }) {
    const cached = log.cachedTokens === null ? <span className="text-muted-foreground">上游未提供</span> : log.cachedTokens.toLocaleString("zh-CN");
    return <TableRow>
        <TableCell className="whitespace-nowrap text-xs">{log.createdAt}</TableCell><TableCell>{log.userEmail || "系统"}</TableCell><TableCell><code className="text-xs">{log.apiKey}</code></TableCell><TableCell>{log.model}</TableCell>
        <TableCell>{nullable(log.promptTokens)}</TableCell><TableCell>{nullable(log.completionTokens)}</TableCell><TableCell>{cached}</TableCell><TableCell>{hitRate(log)}</TableCell><TableCell>{formatQuota(log.costRaw)}</TableCell><TableCell>{log.latencyMs == null ? "—" : `${log.latencyMs.toLocaleString("zh-CN")} ms`}</TableCell><TableCell><Badge variant={log.status >= 200 && log.status < 400 ? "success" : "destructive"}>{log.status}</Badge></TableCell>
    </TableRow>;
}
function StatCard({ title, value, detail }: { title: string; value: string; detail?: string }) {
    return <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent><div className="text-xl font-bold">{value}</div>{detail && <div className="mt-1 text-xs text-muted-foreground">{detail}</div>}</CardContent></Card>;
}
function nullable(value: number | null): string { return value == null ? "—" : value.toLocaleString("zh-CN"); }
function hitRate(log: AdminRequestLog): string {
    if (log.cachedTokens === null) return "上游未提供";
    if (log.cachedTokens === undefined) return "—";
    const prompt = log.promptTokens;
    return prompt == null || prompt === 0 ? "—" : `${(log.cachedTokens / prompt * 100).toFixed(1)}%`;
}
function tsvCell(value: string): string { return value.replace(/[\t\r\n]+/g, " "); }