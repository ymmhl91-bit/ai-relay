type Variables = {
    lang: string | undefined | null
}

type AnalyticsEngineDataPoint = {
    blobs?: string[];
    doubles?: number[];
    indexes?: string[];
}

interface AnalyticsEngineDataset {
    writeDataPoint: (point: AnalyticsEngineDataPoint) => void;
    writeDataPoints?: (points: AnalyticsEngineDataPoint[]) => void;
}

type CloudflareBindings = {
    DB: D1Database;
    ASSETS: Fetcher;
    ADMIN_TOKEN: string;
    CF_API_TOKEN?: string;
    CF_ACCOUNT_ID?: string;
    FRONTEND_DEV_SERVER_URL?: string;
    USAGE_ANALYTICS?: AnalyticsEngineDataset;
    USAGE_ANALYTICS_DATASET?: string;
    DISABLE_ANALYTICS_QUERIES?: string;
    // 管理端 API 允许的跨域来源（逗号分隔），未设置时仅允许同源访问
    ADMIN_CORS_ORIGINS?: string;
}

type HonoCustomType = {
    "Bindings": CloudflareBindings;
    "Variables": Variables;
}

// 数据库表行的基础结构
type BaseDbRow = {
    created_at: string;
    updated_at: string;
}

// channel_config 表的行结构
type ChannelConfigRow = BaseDbRow & {
    key: string;
    value: string; // JSON 字符串，解析后为 ChannelConfig 类型
}

// api_token 表的行结构
type ApiTokenRow = BaseDbRow & {
    key: string;
    value: string; // JSON 字符串，解析后为 ApiTokenData 类型
    usage: number; // 原始计费单位整数
    owner_user_id: string; // 归属用户 ID，老数据为 'system'
}

type ChannelType =
    | "azure-openai"
    | "openai"
    | "gemini"
    | "azure-openai-audio"
    | "openai-audio"
    | "claude"
    | "claude-to-openai"
    | "openai-responses"
    | "azure-openai-responses"
    | undefined
    | null;

type ChannelModelMapping = {
    id: string;
    name: string;
    enabled?: boolean;
    default_params?: Record<string, unknown>;
}

type ChannelConfig = {
    name: string;
    type: ChannelType;
    endpoint: string;
    enabled?: boolean;
    weight?: number;
    api_key?: string;
    api_keys?: string[];
    auto_retry?: boolean;
    auto_rotate?: boolean;
    models?: ChannelModelMapping[];
    supported_models?: string[];
    deployment_mapper?: Record<string, string>;
    model_pricing?: Record<string, ModelPricing>;
}

type ChannelConfigMap = {
    [key: string]: ChannelConfig;
}

type OpenAIResponse = {
    usage?: Usage
}

type Usage = {
    prompt_tokens?: number,
    completion_tokens?: number,
    total_tokens?: number,
    cached_tokens?: number,
}

type oawKeyPayload = {
    channel_key: string;
    multipler: number | undefined | null;
}

type CommonResponse = {
    success?: boolean;
    message?: string;
    data?: any;
}

type PricingBillingMode = "volume" | "request";

type ModelPricing = {
    billingMode?: PricingBillingMode;
    input?: number;
    output?: number;
    /** @deprecated 旧字段，等价于 cache_write 与 cache_read 同时取该值 */
    cache?: number;
    /** 缓存写入单价（元/M token × 1000） */
    cache_write?: number;
    /** 缓存读取单价（元/M token × 1000） */
    cache_read?: number;
    // 兼容旧版独立按次收费配置
    request?: number;
}

type BillingConfig = {
    displayDecimals: number;
}

type AdminSecurityConfig = {
    enabled: boolean;
    telegramBotToken: string;
    telegramChatId: string;
    verifiedFingerprint: string;
    verifiedAt: string | null;
}

type ApiDocsConfig = {
    enabled: boolean;
}

type SystemConfig = BillingConfig & {
    adminSecurity: AdminSecurityConfig;
    apiDocs: ApiDocsConfig;
}

type ApiTokenData = {
    name: string;
    channel_keys: string[];
    total_quota: number; // 原始计费单位整数，-1 表示无限额度

    // ===== 以下字段全部可选，缺失即「不限制」，老数据零迁移即可用 =====
    // 模型白名单。空数组或缺失 = 不限制
    model_whitelist?: string[];
    // 滚动窗口花费上限，原始计费单位（1 元 = 1e9）。缺失或 <= 0 表示该窗口不限
    limit_5h?: number;
    limit_1d?: number;
    limit_7d?: number;
    // 到期时间，ISO 8601 字符串；null / 缺失 = 永不过期
    expires_at?: string | null;
    
}

type RequestTrackingState = {
    retryCount: number;
    upstreamStatus?: number;
    errorSummary?: string;
}

type AdminLoginChallengeRow = BaseDbRow & {
    id: string;
    code_hash: string;
    expires_at: string;
    attempts: number;
    max_attempts: number;
    request_ip: string;
    request_country: string;
    request_region: string;
    request_city: string;
    request_colo: string;
    request_timezone: string;
}

type AdminSessionRow = BaseDbRow & {
    token_hash: string;
    expires_at: string;
    last_used_at: string;
}

// users 表的行结构
type UserRow = BaseDbRow & {
    id: string;
    email: string;
    display_name: string;
    password_hash: string;
    role: "admin" | "user";
    status: "active" | "banned";
    quota_total: number;
    invite_code: string | null;
};

// invite_code 表的行结构
type InviteCodeRow = BaseDbRow & {
    code: string;
    created_by: string;
    max_uses: number;
    used_count: number;
    expires_at: string | null;
    note: string;
    // v3 新增列（运行时迁移补上，老数据为 NULL）
    owner_user_id?: string | null;
    signup_bonus?: number | null;
};

// user_session 表的行结构
type UserSessionRow = BaseDbRow & {
    token_hash: string;
    user_id: string;
    expires_at: string;
};