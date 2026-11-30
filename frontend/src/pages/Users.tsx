import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, KeyRound, Search, Users as UsersIcon } from "lucide-react";
import { apiClient } from "@/api/client";
import { type AdminUser, type AdminUserUpdate } from "@/types";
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

// 管理员用户面板：分页搜索、配额/状态编辑、密码重置
export function Users() {
    const queryClient = useQueryClient();
    const { addToast } = useToast();
    const [searchInput, setSearchInput] = useState("");
    const [search, setSearch] = useState("");
    const [offset, setOffset] = useState(0);
    const [editUser, setEditUser] = useState<AdminUser | null>(null);
    const [editName, setEditName] = useState("");
    const [editQuota, setEditQuota] = useState("");
    const [editStatus, setEditStatus] = useState<"active" | "disabled">("active");
    const [editError, setEditError] = useState("");
    const [passwordUser, setPasswordUser] = useState<AdminUser | null>(null);
    const [newPassword, setNewPassword] = useState("");
    const [passwordError, setPasswordError] = useState("");

    const usersQuery = useQuery({
        queryKey: ["admin-users", search, offset],
        queryFn: async () => {
            const response = await apiClient.listAdminUsers({ limit: 50, offset, q: search || undefined });
            return response.data ?? { total: 0, items: [] };
        },
    });
    const users = usersQuery.data?.items ?? [];
    const total = usersQuery.data?.total ?? 0;
    const summary = useMemo(() => ({
        userCount: total,
        requests: users.reduce((sum, user) => sum + user.requestCount, 0),
        cost: users.reduce((sum, user) => sum + user.quotaUsed, 0),
    }), [users, total]);

    const updateMutation = useMutation({
        mutationFn: (payload: { id: string; changes: AdminUserUpdate }) => apiClient.updateAdminUser(payload.id, payload.changes),
        onSuccess: () => {
            addToast("用户信息已更新", "success");
            setEditUser(null);
            queryClient.invalidateQueries({ queryKey: ["admin-users"] });
        },
        onError: (error) => setEditError(error instanceof Error ? error.message : "更新失败"),
    });
    const passwordMutation = useMutation({
        mutationFn: (payload: { id: string; password: string }) => apiClient.resetAdminUserPassword(payload.id, payload.password),
        onSuccess: () => {
            addToast("密码已重置，该用户的所有登录会话已失效", "success");
            setPasswordUser(null);
            setNewPassword("");
            setPasswordError("");
        },
        onError: (error) => setPasswordError(error instanceof Error ? error.message : "重置密码失败"),
    });

    const openEdit = (user: AdminUser) => {
        setEditUser(user);
        setEditName(user.displayName || "");
        setEditQuota(user.quotaTotal === -1 ? "-1" : String(user.quotaTotal / 1e9));
        setEditStatus(user.status);
        setEditError("");
    };
    const submitEdit = (event: FormEvent) => {
        event.preventDefault();
        if (!editUser) return;
        const amount = Number(editQuota);
        if (!Number.isFinite(amount) || (amount < 0 && amount !== -1)) {
            setEditError("额度必须是非负金额，或 -1 表示无限");
            return;
        }
        updateMutation.mutate({
            id: editUser.id,
            changes: {
                displayName: editName.trim(),
                quotaTotal: amount === -1 ? -1 : Math.round(amount * 1e9),
                status: editStatus,
            },
        });
    };
    const submitPassword = (event: FormEvent) => {
        event.preventDefault();
        if (!passwordUser) return;
        if (newPassword.length < 8) {
            setPasswordError("新密码至少需要 8 位");
            return;
        }
        setPasswordError("");
        passwordMutation.mutate({ id: passwordUser.id, password: newPassword });
    };

    return (
        <PageContainer title="用户管理" description="查看用户用量、管理额度与账户状态">
            <div className="mb-5 flex flex-col gap-3 sm:flex-row">
                <form className="flex flex-1 gap-2" onSubmit={(event) => {
                    event.preventDefault();
                    setOffset(0);
                    setSearch(searchInput.trim());
                }}>
                    <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input className="pl-9" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="搜索邮箱或名称" />
                    </div>
                    <Button type="submit">搜索</Button>
                </form>
            </div>

            <div className="mb-6 grid gap-4 sm:grid-cols-3">
                <StatCard title="用户总数" value={summary.userCount.toLocaleString("zh-CN")} />
                <StatCard title="当前结果请求数" value={summary.requests.toLocaleString("zh-CN")} />
                <StatCard title="当前结果总消耗" value={formatQuota(summary.cost)} />
            </div>

            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-base"><UsersIcon className="h-4 w-4" />用户列表</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                    {usersQuery.isLoading ? <div className="p-8 text-center text-sm text-muted-foreground">加载中…</div>
                        : usersQuery.isError ? <div className="p-4"><Alert variant="destructive"><AlertDescription>{usersQuery.error instanceof Error ? usersQuery.error.message : "加载用户失败"}</AlertDescription></Alert></div>
                            : users.length === 0 ? <div className="p-8 text-center text-sm text-muted-foreground">没有找到用户</div>
                                : <Table>
                                    <TableHeader><TableRow>
                                        <TableHead>邮箱</TableHead><TableHead>名称</TableHead><TableHead>额度</TableHead><TableHead>已用</TableHead><TableHead>请求数</TableHead><TableHead>Key 数</TableHead><TableHead>状态</TableHead><TableHead>最后活跃</TableHead><TableHead className="text-right">操作</TableHead>
                                    </TableRow></TableHeader>
                                    <TableBody>{users.map((user) => <TableRow key={user.id}>
                                        <TableCell className="font-medium">{user.email}</TableCell>
                                        <TableCell>{user.displayName || "—"}</TableCell>
                                        <TableCell>{user.quotaTotal === -1 ? "无限" : formatQuota(user.quotaTotal)}</TableCell>
                                        <TableCell>{formatQuota(user.quotaUsed)}</TableCell>
                                        <TableCell>{user.requestCount.toLocaleString("zh-CN")}</TableCell>
                                        <TableCell>{user.tokenCount}</TableCell>
                                        <TableCell><Badge variant={user.status === "active" ? "success" : "secondary"}>{user.status === "active" ? "正常" : "已停用"}</Badge></TableCell>
                                        <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{user.lastActiveAt || "从未活跃"}</TableCell>
                                        <TableCell className="text-right whitespace-nowrap">
                                            <Button variant="ghost" size="sm" onClick={() => openEdit(user)}><Pencil className="h-4 w-4" />编辑</Button>
                                            <Button variant="ghost" size="sm" onClick={() => { setPasswordUser(user); setNewPassword(""); setPasswordError(""); }}><KeyRound className="h-4 w-4" />重置密码</Button>
                                        </TableCell>
                                    </TableRow>)}</TableBody>
                                </Table>}
                </CardContent>
            </Card>
            <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
                <span>共 {total} 位用户</span>
                <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={offset === 0 || usersQuery.isFetching} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</Button>
                    <Button variant="outline" size="sm" disabled={offset + users.length >= total || usersQuery.isFetching} onClick={() => setOffset(offset + 50)}>下一页</Button>
                </div>
            </div>

            <Dialog open={editUser !== null} onOpenChange={(open) => !open && setEditUser(null)}>
                <DialogContent><DialogHeader><DialogTitle>编辑用户</DialogTitle><DialogDescription>{editUser?.email}</DialogDescription></DialogHeader>
                    <form onSubmit={submitEdit} className="space-y-4">
                        <div className="space-y-2"><Label htmlFor="edit-name">名称</Label><Input id="edit-name" value={editName} onChange={(event) => setEditName(event.target.value)} maxLength={100} /></div>
                        <div className="space-y-2"><Label htmlFor="edit-quota">总额度（元，-1 表示无限）</Label><Input id="edit-quota" type="number" min={-1} step="0.01" value={editQuota} onChange={(event) => setEditQuota(event.target.value)} required /></div>
                        <div className="space-y-2"><Label htmlFor="edit-status">账户状态</Label><Select id="edit-status" value={editStatus} onChange={(event) => setEditStatus(event.target.value as "active" | "disabled")}><option value="active">正常</option><option value="disabled">停用</option></Select></div>
                        {editError && <Alert variant="destructive"><AlertDescription>{editError}</AlertDescription></Alert>}
                        <DialogFooter><Button type="button" variant="outline" onClick={() => setEditUser(null)}>取消</Button><Button type="submit" disabled={updateMutation.isPending}>{updateMutation.isPending ? "保存中…" : "保存"}</Button></DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={passwordUser !== null} onOpenChange={(open) => { if (!open) { setPasswordUser(null); setNewPassword(""); setPasswordError(""); } }}>
                <DialogContent><DialogHeader><DialogTitle>重置密码</DialogTitle><DialogDescription>为 {passwordUser?.email} 设置新密码。设置新密码后，该用户所有设备会被强制退出登录。</DialogDescription></DialogHeader>
                    <form onSubmit={submitPassword} className="space-y-4">
                        <div className="space-y-2"><Label htmlFor="new-password">新密码</Label><Input id="new-password" type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="至少 8 位" required /></div>
                        {passwordError && <Alert variant="destructive"><AlertDescription>{passwordError}</AlertDescription></Alert>}
                        <DialogFooter><Button type="button" variant="outline" onClick={() => setPasswordUser(null)}>取消</Button><Button type="submit" disabled={passwordMutation.isPending}>{passwordMutation.isPending ? "重置中…" : "确认重置"}</Button></DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </PageContainer>
    );
}

function StatCard({ title, value }: { title: string; value: string }) {
    return <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent><div className="text-2xl font-bold">{value}</div></CardContent></Card>;
}