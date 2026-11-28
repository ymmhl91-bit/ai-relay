// 邀请码（管理员视角）
// 后端 GET /api/admin/invite 返回的是本结构；createdAt/updatedAt 为 SQLite 时间字符串
export interface InviteCode {
    code: string;
    createdBy: string;
    maxUses: number;
    usedCount: number;
    /** ISO 时间字符串；null 表示永久有效 */
    expiresAt: string | null;
    note: string;
    createdAt: string;
    updatedAt: string;
}

// 新建或更新邀请码的请求体
export interface InviteCodeUpsertPayload {
    max_uses?: number;
    expires_at?: string | null;
    note?: string;
}
