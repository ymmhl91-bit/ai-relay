import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, Megaphone } from "lucide-react";
import { apiClient } from "@/api/client";
import { PageContainer } from "@/components/ui/page-container";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

/**
 * 公告列表（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 5.1）
 *
 * 与弹窗的区别：这里能看到所有已发布公告（包括已读的），弹窗只弹未读的强制项。
 */
export function UserAnnouncements() {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: ["user-announcements"],
        queryFn: async () => {
            const response = await apiClient.userAnnouncements();
            return response.data?.items ?? [];
        },
    });

    const readMutation = useMutation({
        mutationFn: async (id: number) => {
            await apiClient.markAnnouncementRead(id);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["user-announcements"] });
        },
    });

    const items = query.data ?? [];
    const unreadCount = items.filter((item) => !item.read).length;

    return (
        <PageContainer
            title="公告"
            description={unreadCount > 0 ? `${unreadCount} 条未读` : "全部已读"}
        >
            {query.isError && (
                <Alert variant="destructive" className="mb-5">
                    <AlertDescription>
                        {query.error instanceof Error ? query.error.message : "加载失败"}
                    </AlertDescription>
                </Alert>
            )}

            {query.isLoading ? (
                <p className="py-12 text-center text-sm text-muted-foreground">加载中…</p>
            ) : items.length === 0 ? (
                <Card>
                    <CardContent className="py-14 text-center">
                        <Megaphone className="mx-auto mb-3 h-8 w-8 text-muted-foreground/40" />
                        <p className="text-sm text-muted-foreground">暂时还没有公告</p>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-3">
                    {items.map((item) => (
                        <Card key={item.id} className={cn(!item.read && "border-primary/40")}>
                            <CardContent className="pt-4">
                                <div className="mb-2 flex flex-wrap items-center gap-2">
                                    {!item.read && (
                                        <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                                    )}
                                    <span className="text-sm font-semibold">{item.title}</span>
                                    {item.forcePopup && (
                                        <Badge variant="outline" className="text-[10px] font-normal">
                                            <Bell className="mr-1 h-2.5 w-2.5" />
                                            重要
                                        </Badge>
                                    )}
                                    <span className="ml-auto text-[11px] text-muted-foreground">
                                        {formatTime(item.publishedAt)}
                                    </span>
                                </div>

                                {/* 纯文本 + 保留换行；不做 markdown，避免 XSS */}
                                <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                                    {item.body}
                                </div>

                                {!item.read && (
                                    <div className="mt-3">
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => readMutation.mutate(item.id)}
                                            disabled={readMutation.isPending}
                                        >
                                            标记已读
                                        </Button>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    ))}
                </div>
            )}
        </PageContainer>
    );
}

const formatTime = (value: string): string => {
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