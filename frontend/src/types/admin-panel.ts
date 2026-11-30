

// 管理员用户列表统计与记录
export interface AdminUser {
    id: string;
    email: string;
    displayName: string;
    role: string;
    status: "active" | "disabled";
    quotaTotal: number;
    quotaUsed: number;
    quotaRemaining: number;
    tokenCount: number;
    requestCount: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number | null;
    lastActiveAt: string | null;
    createdAt: string;
}

export interface AdminUsersData {
    total: number;
    items: AdminUser[];
}

export interface AdminUserUpdate {
    quotaTotal?: number;
    status?: "active" | "disabled";
    displayName?: string;
}

// 请求日志与汇总（cachedTokens=null 表示上游未提供，0 表示确实为零）
export interface AdminRequestLog {
    id: number;
    userId: string | null;
    userEmail: string | null;
    apiKey: string;
    model: string;
    channelKey: string;
    promptTokens: number | null;
    completionTokens: number | null;
    cachedTokens: number | null;
    totalTokens: number | null;
    costRaw: number;
    stream: boolean;
    status: number;
    latencyMs: number | null;
    upstreamLatencyMs: number | null;
    errorCode: string | null;
    createdAt: string;
}

export interface AdminLogsData {
    total: number;
    items: AdminRequestLog[];
    cleanupRan?: boolean;
    deletedByCleanup?: number;
}

export interface AdminLogStats {
    totalRequests: number;
    successRequests: number;
    failedRequests: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    costRaw: number;
    avgLatencyMs: number;
    cacheHitRate: number | null;
    cacheSupport: {
        supportedRequests: number;
        totalRequests: number;
        note: string;
    };
}

export interface AdminLogFilters {
    userId?: string;
    apiKey?: string;
    model?: string;
    status?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
}

export interface AdminLogRetention {
    days: number;
}

export interface AdminLogCleanupResult {
    deleted: number;
}