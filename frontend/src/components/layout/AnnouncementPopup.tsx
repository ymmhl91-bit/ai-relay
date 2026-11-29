import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Bell, ChevronRight } from "lucide-react";
import { apiClient } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import type { UserAnnouncement } from "@/types";

/**
 * 强制弹窗（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 5.2）
 *
 * 规则：
 * - 只弹 forcePopup && !read 的公告
 * - 按 id 升序，一条一条弹（先发的先看完，符合直觉）
 * - 点「已读」才进入下一条，不能一次跳过
 * - 本次会话内弹完就不再拉取，避免关掉一个又冒出来
 *
 * 为什么不用 useQuery 的自动重取：这里需要「队列」语义，
 * 弹完一条要从队列里移除，而不是跟着缓存刷新反复出现。
 */
export function AnnouncementPopup() {
    // 本地队列：进入页面时拉一次，之后完全由本地状态驱动
    const [queue, setQueue] = useState<UserAnnouncement[]>([]);
    // 已初始化过就不再拉取（避免每个路由切换都重新弹）
    const [initialized, setInitialized] = useState(false);

    const listQuery = useQuery({
        queryKey: ["user-announcements"],
        queryFn: async () => {
            try {
                const response = await apiClient.userAnnouncements();
                return response.data?.items ?? [];
            } catch {
                // 公告拉取失败绝不能影响页面：未登录、网络抖动、后端 500 都走这里，
                // 统一当作「没有公告」，静默跳过。
                // 弹窗是附加功能，不能因为它把整个用户中心卡住。
                return [] as UserAnnouncement[];
            }
        },
        enabled: !initialized,
        staleTime: Infinity,
        // 失败也不重试，避免 401 时反复打后端
        retry: false,
    });

    useEffect(() => {
        if (initialized || !listQuery.data) {
            return;
        }

        // 规则：强制弹窗 + 未读，按 id 升序
        const pending = listQuery.data
            .filter((item) => item.forcePopup && !item.read)
            .sort((a, b) => a.id - b.id);

        setQueue(pending);
        setInitialized(true);
    }, [initialized, listQuery.data]);

    const readMutation = useMutation({
        mutationFn: async (id: number) => {
            await apiClient.markAnnouncementRead(id);
        },
        onSuccess: (_data, id) => {
            // 只有标记成功才从队列里移除，保证「没记上就还会再弹」
            setQueue((prev) => prev.filter((item) => item.id !== id));
        },
    });

    const current = queue[0] ?? null;
    const remaining = queue.length;

    if (!current) {
        return null;
    }

    return (
        <Dialog
            open
            onOpenChange={(open) => {
                // 强制弹窗不允许点遮罩或按 Esc 关掉：
                // 必须走「已读」按钮，否则用户会以为关掉就算看过了。
                // 这里刻意什么都不做，让 Dialog 保持打开。
                if (!open && import.meta.env.DEV) {
                    console.debug("[announcement] force popup cannot be dismissed by backdrop");
                }
            }}
        >
            <DialogContent
                // 覆盖默认的关闭按钮：强制公告必须点「已读」
                className="[&>button]:hidden"
            >
                <DialogHeader>
                    <DialogTitle className="flex flex-wrap items-center gap-2 pr-2">
                        <Bell className="h-4 w-4 flex-shrink-0 text-primary" />
                        <span className="min-w-0 break-words">{current.title}</span>
                        <Badge variant="outline" className="text-[10px] font-normal">
                            重要公告
                        </Badge>
                    </DialogTitle>
                    <DialogDescription>
                        {remaining > 1
                            ? `还有 ${remaining} 条公告待阅读，阅读完这条会自动显示下一条`
                            : "阅读完后点击「已读」，之后不再弹出"}
                    </DialogDescription>
                </DialogHeader>

                <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 text-xs leading-relaxed">
                    {current.body}
                </div>

                <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
                    <span className="text-[11px] text-muted-foreground">
                        {remaining > 1 ? `第 1 条 / 共 ${remaining} 条` : null}
                    </span>
                    <Button
                        onClick={() => readMutation.mutate(current.id)}
                        disabled={readMutation.isPending}
                    >
                        {readMutation.isPending ? "处理中…" : "我已阅读"}
                        {!readMutation.isPending && remaining > 1 && (
                            <ChevronRight className="h-4 w-4" />
                        )}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}