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

    // ===== v2 新增（USER_FRONTEND_V2_CONTRACT.md 3.6）=====
    // 供应商展示名。后端只给名字，不给渠道标识本身
    channelNames?: string[];
    // 模型白名单；空数组 = 不限
    modelWhitelist?: string[];
    // 滚动窗口上限（原始计费单位）；null = 不限
    limit5h?: number | null;
    limit1d?: number | null;
    limit7d?: number | null;
    // 到期时间 ISO 字符串；null = 永不过期
    expiresAt?: string | null;
}

// 创建 Key 的返回（key 是完整的，仅此一次）
// 注意：这里**不能**有 channelNames / channelKeys。
// 后端创建响应只回 id/key/name/totalQuota/modelWhitelist/限额/有效期；
// 声明了却拿不到，会让「创建后展示供应商名」这类需求在类型层面假装可行，
// 实际运行时永远是 undefined——与 Users 页 keyCount 是同一类坑。
export interface CreatedUserToken {
    id: number;
    key: string;
    name: string;
    totalQuota: number;
    modelWhitelist?: string[];
    limit5h?: number | null;
    limit1d?: number | null;
    limit7d?: number | null;
    expiresAt?: string | null;
}

// 创建 Key 的参数（v2）
export interface CreateUserTokenParams {
    name: string;
    // 供应商引用：模型广场返回的不可逆短摘要，不是渠道标识本身
    channelRef: string;
    // 模型白名单；空数组表示不限制
    modelWhitelist?: string[];
    // 三个滚动窗口上限（原始计费单位）；不传表示不限
    limit5h?: number;
    limit1d?: number;
    limit7d?: number;
    // 到期时间 ISO 字符串；不传表示永不过期
    expiresAt?: string | null;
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

// ===== 仪表盘（GET /api/user/dashboard）=====

export interface DashboardTotals {
    requestCount: number;
    promptTokens: number;
    completionTokens: number;
    // 上游未提供 cached_tokens 的请求不计入求和（不是补 0）
    cachedTokens: number;
    totalTokens: number;
    costRaw: number;
    // prompt 为 0 时没有分母，后端给 null，前端显示「—」
    cacheHitRate: number | null;
}

export interface DashboardByKeyRow {
    // 已删除的 Key 为 null
    tokenId: number | null;
    name: string;
    maskedKey: string;
    requestCount: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    costRaw: number;
}

export interface DashboardByModelRow {
    model: string;
    requestCount: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    costRaw: number;
}

export interface DashboardData {
    totals: DashboardTotals;
    byKey: DashboardByKeyRow[];
    byModel: DashboardByModelRow[];
}

// ===== 模型广场（GET /api/user/models）=====

export interface ModelSquarePricing {
    billingMode: "volume" | "request";
    // 以下均为「元 / 百万 token」；上游未配置为 null（不是 0）
    input: number | null;
    output: number | null;
    cacheWrite: number | null;
    cacheRead: number | null;
    request: number | null;
}

export interface ModelSquareModel {
    name: string;
    upstreamId: string;
    pricing: ModelSquarePricing;
}

export interface ModelSquareChannel {
    // 不可逆短摘要，创建 Key 时回传这个值
    channelRef: string;
    channelName: string;
    channelType: string;
    tag: string;
    modelCount: number;
    minInputPrice: number | null;
    models: ModelSquareModel[];
}

export interface ModelSquareProvider {
    provider: string;
    channels: ModelSquareChannel[];
}

export interface ModelSquareData {
    providers: ModelSquareProvider[];
}

// ===== 兑换码（POST /api/user/redeem）=====

export interface RedeemResult {
    amount: number;
    quotaTotal: number;
    // 无限额度时后端不核销兑换码，这里为 true
    notConsumed?: boolean;
    message?: string;
}

// ===== 兑换码管理（管理端 /api/admin/redemption）=====

export interface AdminRedemptionCode {
    code: string;
    /** 原始计费单位 */
    amountRaw: number;
    /** 元 */
    amountYuan: number;
    maxUses: number;
    usedCount: number;
    /** null = 永不过期 */
    expiresAt: string | null;
    note: string;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
}

export interface CreateRedemptionPayload {
    /** 元；后端换算成原始单位 */
    amount_yuan: number;
    max_uses?: number;
    expires_at?: string | null;
    note?: string;
    /** 可选：指定码面（默认后端随机生成 RD-XXXXXXXX） */
    code?: string;
}

// 单用户 Key 数量上限（后端硬限制，超出返回 400）
export const USER_TOKEN_LIMIT = 5;

// ===== v3：邀请返利（GET /api/user/invite）=====

export interface MyInviteRules {
    /** 邀请一人，邀请者到账（原始单位） */
    inviterRewardRaw: number;
    /** 邀请一人，被邀请人到账（原始单位） */
    inviteeRewardRaw: number;
    /** 累计可发出额度上限（原始单位），0 表示不限制 */
    capRaw: number;
    /** 我已经发出的总额度 = 邀请者返利 + 被邀请人赠送 */
    usedRaw: number;
    /** 剩余可用额度；capRaw 为 0 时为 null（表示不限） */
    remainingRaw: number | null;
}

export interface MyInviteCode {
    code: string;
    maxUses: number;
    usedCount: number;
    expiresAt: string | null;
    note: string;
    createdAt: string;
}

export interface MyInviteRecord {
    /** 已打码：a***@example.com */
    email: string;
    rewardRaw: number;
    createdAt: string;
}

export interface MyInviteData {
    rules: MyInviteRules;
    /** null 表示还没建过邀请码 */
    code: MyInviteCode | null;
    invited: MyInviteRecord[];
    totalRewardRaw: number;
}

export interface CreateInviteParams {
    max_uses?: number;
    expires_at?: string | null;
    note?: string;
}

// ===== v3：公告（GET /api/user/announcement）=====

export interface UserAnnouncement {
    id: number;
    title: string;
    body: string;
    forcePopup: boolean;
    publishedAt: string;
    /** 当前用户是否已读 */
    read: boolean;
}

// ===== v3：管理端 =====

export interface InviteRewardConfig {
    newUserRewardRaw: number;
    newUserRewardYuan: number;
    inviterRewardRaw: number;
    inviterRewardYuan: number;
    /** 累计可发出额度上限（原始单位），0 表示不限制 */
    capRaw: number;
    capYuan: number;
}

export interface AdminAnnouncement {
    id: number;
    title: string;
    body: string;
    forcePopup: boolean;
    published: boolean;
    publishedAt: string | null;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
}

export interface AdminAnnouncementPayload {
    id?: number;
    title: string;
    body: string;
    force_popup?: boolean;
    published?: boolean;
    published_at?: string | null;
}