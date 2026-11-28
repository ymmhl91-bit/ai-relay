import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Pencil, Plus, Trash2, Bell, Eye, EyeOff } from "lucide-react";
import { apiClient } from "@/api/client";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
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
import type { AdminAnnouncement } from "@/types";

/**
 * 管理员公告管理（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 5.4）
 *
 * 两个开关互不干扰：
 * - forcePopup：发布时强制弹窗（用户点已读后不再弹）
 * - published：是否发布（关闭 = 草稿，用户侧看不到）
 */
export function Announcements() {
    const queryClient = useQueryClient();
    const { addToast } = useToast();

    const [editorOpen, setEditorOpen] = useState(false);
    const [editing, setEditing] = useState<AdminAnnouncement | null>(null);
    const [title, setTitle] = useState("");
    const [body, setBody] = useState("");
    const [forcePopup, setForcePopup] = useState(false);
    const [published, setPublished] = useState(true);
    const [error, setError] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<AdminAnnouncement | null>(null);

    const listQuery = useQuery({
        queryKey: ["admin-announcements"],
        queryFn: async () => {
            const response = await apiClient.listAdminAnnouncements();
            return response.data ?? [];
        },
    });

    const items = listQuery.data ?? [];

    const openCreate = () => {
        setEditing(null);
        setTitle("");
        setBody("");
        setForcePopup(false);
        setPublished(true);
        setError("");
        setEditorOpen(true);
    };

    const openEdit = (item: AdminAnnouncement) => {
        setEditing(item);
        setTitle(item.title);
        setBody(item.body);
        setForcePopup(item.forcePopup);
        setPublished(item.published);
        setError("");
        setEditorOpen(true);
    };

    const saveMutation = useMutation({
        mutationFn: async () => {
            const trimmedTitle = title.trim();
            const trimmedBody = body.trim();

            if (!trimmedTitle) {
                throw new Error("请填写标题");
            }
            if (!trimmedBody) {
                throw new Error("请填写正文");
            }

            const response = await apiClient.upsertAnnouncement({
                id: editing?.id,
                title: trimmedTitle,
                body: trimmedBody,
                force_popup: forcePopup,
                published,
            });

            if (!response.success) {
                throw new Error(response.message || "保存失败");
            }

            return response;
        },
        onSuccess: () => {
            setEditorOpen(false);
            addToast(editing ? "公告已更新" : "公告已发布", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-announcements"] });
            queryClient.invalidateQueries({ queryKey: ["user-announcements"] });
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "保存失败");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (id: number) => {
            await apiClient.deleteAnnouncement(id);
        },
        onSuccess: () => {
            setDeleteTarget(null);
            addToast("公告已删除", "success");
            queryClient.invalidateQueries({ queryKey: ["admin-announcements"] });
            queryClient.invalidateQueries({ queryKey: ["user-announcements"] });
        },
        onError: (err) => {
            addToast(err instanceof Error ? err.message : "删除失败", "error");
            setDeleteTarget(null);
        },
    });

    return (
        <PageContainer
            title="公告管理"
            description="发布给所有用户看的公告；可设置发布时强制弹窗"
            actions={
                <Button onClick={openCreate}>
                    <Plus className="h-4 w-4" />
                    新建公告
                </Button>
            }
        >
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
                        <Megaphone className="h-4 w-4" />
                        公告列表
                        <Badge variant="secondary">{items.length}</Badge>
                    </CardTitle>
                    <CardDescription>
                        「强制弹窗」只在发布那一刻对未读用户生效；用户点「已读」后不会再弹
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {listQuery.isLoading ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">加载中…</p>
                    ) : items.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                            还没有公告，点击右上角「新建公告」开始
                        </p>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>标题</TableHead>
                                        <TableHead>状态</TableHead>
                                        <TableHead>弹窗</TableHead>
                                        <TableHead>发布时间</TableHead>
                                        <TableHead className="text-right">操作</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {items.map((item) => (
                                        <TableRow key={item.id}>
                                            <TableCell className="max-w-[280px]">
                                                <div className="truncate font-medium">{item.title}</div>
                                                <div className="truncate text-[11px] text-muted-foreground">
                                                    {item.body.slice(0, 60)}
                                                </div>
                                            </TableCell>
                                            <TableCell>
                                                {item.published ? (
                                                    <Badge variant="outline" className="text-[10px]">
                                                        <Eye className="mr-1 h-2.5 w-2.5" />
                                                        已发布
                                                    </Badge>
                                                ) : (
                                                    <Badge variant="secondary" className="text-[10px]">
                                                        <EyeOff className="mr-1 h-2.5 w-2.5" />
                                                        草稿
                                                    </Badge>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                {item.forcePopup ? (
                                                    <Badge className="text-[10px]">
                                                        <Bell className="mr-1 h-2.5 w-2.5" />
                                                        强制
                                                    </Badge>
                                                ) : (
                                                    <span className="text-[11px] text-muted-foreground">—</span>
                                                )}
                                            </TableCell>
                                            <TableCell className="text-[11px] text-muted-foreground">
                                                {item.publishedAt
                                                    ? new Date(item.publishedAt).toLocaleString("zh-CN")
                                                    : "—"}
                                            </TableCell>
                                            <TableCell className="text-right">
                                                <div className="flex justify-end gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() => openEdit(item)}
                                                    >
                                                        <Pencil className="h-3.5 w-3.5" />
                                                        编辑
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="text-destructive hover:text-destructive"
                                                        onClick={() => setDeleteTarget(item)}
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                        删除
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* 编辑器 */}
            <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
                <DialogContent className="sm:max-w-[600px]">
                    <DialogHeader>
                        <DialogTitle>{editing ? "编辑公告" : "新建公告"}</DialogTitle>
                        <DialogDescription>
                            纯文本，换行会保留。发布后所有用户都能在「公告」页看到
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-3">
                        <div className="space-y-1.5">
                            <Label htmlFor="ann-title">标题</Label>
                            <Input
                                id="ann-title"
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                maxLength={120}
                                placeholder="例如：服务升级通知"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="ann-body">正文</Label>
                            <Textarea
                                id="ann-body"
                                value={body}
                                onChange={(e) => setBody(e.target.value)}
                                rows={8}
                                maxLength={5000}
                                placeholder="写清楚发生了什么、用户需要做什么"
                            />
                            <div className="text-right text-[11px] text-muted-foreground">
                                {body.length} / 5000
                            </div>
                        </div>

                        <div className="space-y-2 rounded-md border p-3">
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <div className="text-xs font-medium">发布时强制弹窗</div>
                                    <div className="text-[11px] text-muted-foreground">
                                        用户登录后会看到弹窗，点「已读」后不再弹；多条会逐条弹
                                    </div>
                                </div>
                                <Switch checked={forcePopup} onCheckedChange={setForcePopup} />
                            </div>
                            <div className="flex items-center justify-between gap-3 border-t pt-2">
                                <div>
                                    <div className="text-xs font-medium">立即发布</div>
                                    <div className="text-[11px] text-muted-foreground">
                                        关闭则保存为草稿，用户侧看不到
                                    </div>
                                </div>
                                <Switch checked={published} onCheckedChange={setPublished} />
                            </div>
                        </div>

                        {error && (
                            <Alert variant="destructive">
                                <AlertDescription>{error}</AlertDescription>
                            </Alert>
                        )}
                    </div>

                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setEditorOpen(false)}>
                            取消
                        </Button>
                        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                            {saveMutation.isPending ? "保存中…" : editing ? "保存修改" : "发布"}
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
                        <DialogTitle>删除公告</DialogTitle>
                        <DialogDescription>
                            确定要删除「{deleteTarget?.title}」吗？所有用户的已读记录也会一起清掉，
                            此操作不可恢复。
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                            取消
                        </Button>
                        <Button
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