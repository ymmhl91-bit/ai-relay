// 用户侧类型定义（与管理员类型完全隔离）

// 当前登录用户信息（GET /api/user/me）
export interface User {
    id: string;
    email: string;
    displayName?: string;
    role: string;
    // 原始计费单位，1 元 = 1e9
    quotaTotal: number;
    // 注意：/api/user/me 不返回已用量，只能从 /api/user/usage 取 usedTotal
    quotaUsed?: number;
}

// 注册请求参数
export interface UserRegisterParams {
    email: string;
    password: string;
    inviteCode: string;
    displayName?: string;
}

// Key 列表项（key 已被后端打码：前 8 位 + ... + 后 4 位）
export interface UserToken {
    // 数据库 rowid，删除时用它定位；明文 key 永不出现在列表里
    id: number;
    key: string;
    name: string;
    totalQuota: number;
    usage: number;
    createdAt: string;
    requestCount?: number;
    promptTokens?: number;
    completionTokens?: number;
    cachedTokens?: number | null;
}

// 创建 Key 的返回（key 是完整的，仅此一次）
export interface CreatedUserToken {
    id: number;
    key: string;
    name: string;
    totalQuota: number;
}

// 用量汇总（GET /api/user/usage）
// 注意：字段名与后端 myUsage 的响应体严格一致，勿改成 totalQuota/used
export interface UserUsage {
    /** 账号总额度（原始计费单位）；-1 表示无限 */
    quotaTotal: number;
    /** 已用累计（原始计费单位） */
    usedTotal: number;
    /** 剩余 = quotaTotal - usedTotal；无限额度时为 -1 */
    remaining: number;
    /** 当前账号下的 Key 数量 */
    tokenCount: number;
    requestCount?: number;
    promptTokens?: number;
    completionTokens?: number;
    cachedTokens?: number | null;
    cacheHitRate?: number | null;
}

// 单用户 Key 数量上限（后端硬限制，超出返回 400）
export const USER_TOKEN_LIMIT = 5;