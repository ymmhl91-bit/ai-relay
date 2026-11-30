import { Context } from "hono";

import { normalizeChannelConfig } from "../channel-config";
import { CONSTANTS } from "../constants";
import { getJsonSetting } from "../utils";
import { buildChannelRef } from "./channel-ref";

/**
 * 模型广场（见 USER_FRONTEND_V2_CONTRACT.md 3.2）
 *
 * 这个接口是「把管理员侧的渠道配置投影给普通用户看」，
 * 所以必须逐字段白名单构造，绝不能把解析出来的渠道配置对象直接透出去。
 *
 * 红线：
 * 1. 绝不返回 api_key / api_keys / endpoint / model_pricing 原始对象。
 *    normalizeChannelConfig 会把 api_key 合并进 api_keys 数组，一旦展开就泄露。
 * 2. 只返回 enabled !== false 的渠道与 enabled !== false 的模型。
 * 3. 价格用「元 / 百万 token」呈现，换算 = 原始单位 / 1000。
 */

// 渠道类型 → 供应商展示名
const PROVIDER_LABELS: Record<string, { provider: string; order: number }> = {
    openai: { provider: "OpenAI", order: 1 },
    "azure-openai": { provider: "OpenAI", order: 1 },
    "openai-responses": { provider: "OpenAI", order: 1 },
    "azure-openai-responses": { provider: "OpenAI", order: 1 },
    "openai-audio": { provider: "OpenAI", order: 1 },
    "azure-openai-audio": { provider: "OpenAI", order: 1 },
    claude: { provider: "Anthropic", order: 2 },
    "claude-to-openai": { provider: "Anthropic", order: 2 },
    gemini: { provider: "Google", order: 3 },
};

const UNKNOWN_PROVIDER = { provider: "其他", order: 99 };

const resolveProvider = (type: unknown) => {
    if (typeof type !== "string" || !type) {
        return UNKNOWN_PROVIDER;
    }
    return PROVIDER_LABELS[type] || UNKNOWN_PROVIDER;
};

// 原始计费单位（1 元 / M token = 1000）→ 元 / 百万 token
const toYuanPerMillion = (raw: unknown): number | null => {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
        return null;
    }
    return raw / 1000;
};

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 401 | 500
) => {
    return c.json({ success: false, message }, status);
};

type ModelItem = {
    name: string;
    upstreamId: string;
    pricing: {
        billingMode: "volume" | "request";
        input: number | null;
        output: number | null;
        cacheWrite: number | null;
        cacheRead: number | null;
        request: number | null;
    };
};

type ChannelItem = {
    channelRef: string;
    channelName: string;
    channelType: string;
    tag: string;
    modelCount: number;
    minInputPrice: number | null;
    models: ModelItem[];
};

// 渠道短标签：取 key 最后一个连字符之后的部分（codex pro-kitool → kitool），
// 没有连字符就用渠道名
// 未命名渠道的占位文案：绝不回落成渠道 key（红线：channel_keys 不外传）
const UNNAMED_CHANNEL_LABEL = "未命名供应商";

// 徽标文案：优先用管理员起的名字；没起名时用 channelRef 的短摘要。
// 绝不能从渠道 key 里切后缀——`codex-pro-kitool` 切出来的 `kitool` 仍是渠道标识的一部分。
const buildTag = (channelRef: string, channelName: string, hasCustomName: boolean): string => {
    if (hasCustomName) {
        return channelName;
    }
    return channelRef.slice(0, 6).toUpperCase();
};

// GET /api/user/models
export const listPublicModels = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    // 全局定价作为兜底：渠道没配 model_pricing 时用它，与运行时计费口径一致
    const globalPricing = await getJsonSetting<Record<string, ModelPricing>>(
        c,
        CONSTANTS.MODEL_PRICING_KEY
    );

    const channelsResult = await c.env.DB.prepare(
        `SELECT key, value FROM channel_config`
    ).all<Pick<ChannelConfigRow, "key" | "value">>();

    // 供应商名 → 渠道列表
    const grouped = new Map<string, { order: number; channels: ChannelItem[] }>();

    for (const row of channelsResult.results || []) {
        let rawConfig: ChannelConfig;
        try {
            rawConfig = JSON.parse(row.value) as ChannelConfig;
        } catch {
            // 配置解析失败的渠道直接跳过，不把脏数据暴露给用户
            continue;
        }

        // normalizeChannelConfig 会补全 models/supported_models，但其中含 api_keys，绝不外传
        const config = normalizeChannelConfig(rawConfig);

        if (config.enabled === false) {
            continue;
        }

        const enabledModels = (config.models || []).filter(
            (model) => model?.enabled !== false && typeof model.name === "string" && model.name
        );
        if (enabledModels.length === 0) {
            continue;
        }

        // 定价查找：渠道优先，全局兜底，键名大小写不敏感（与运行时 findPricingInMap 一致）
        const findPricing = (modelName: string): Partial<ModelPricing> | null => {
            const channelPricing = config.model_pricing || {};
            if (channelPricing[modelName]) {
                return channelPricing[modelName];
            }

            const lower = modelName.toLowerCase();
            for (const [key, value] of Object.entries(channelPricing)) {
                if (key.toLowerCase() === lower && value) {
                    return value;
                }
            }

            if (globalPricing) {
                if (globalPricing[modelName]) {
                    return globalPricing[modelName];
                }
                for (const [key, value] of Object.entries(globalPricing)) {
                    if (key.toLowerCase() === lower && value) {
                        return value;
                    }
                }
            }

            return null;
        };

        const models: ModelItem[] = enabledModels.map((model) => {
            const pricing = findPricing(model.name) || {};
            const legacyCache = toYuanPerMillion(pricing.cache);

            // 缓存双价的兼容规则与 pricing_api 保持一致：
            // 新字段都没给但旧 cache 有值 → 它同时充当写入与读取
            const rawWrite = toYuanPerMillion(pricing.cache_write);
            const rawRead = toYuanPerMillion(pricing.cache_read);
            const cacheWrite = rawWrite ?? (rawRead === null ? legacyCache : null);
            const cacheRead = rawRead ?? (rawWrite === null ? legacyCache : null);

            return {
                name: model.name,
                upstreamId: model.id || model.name,
                pricing: {
                    billingMode: pricing.billingMode === "request" ? "request" : "volume",
                    input: toYuanPerMillion(pricing.input),
                    output: toYuanPerMillion(pricing.output),
                    cacheWrite,
                    cacheRead,
                    request: toYuanPerMillion(pricing.request),
                },
            };
        });

        // 卡片上的「起价」：取所有模型里最便宜的输入价，全都没配就给 null
        const inputPrices = models
            .map((model) => model.pricing.input)
            .filter((price): price is number => price !== null);
        const minInputPrice = inputPrices.length > 0 ? Math.min(...inputPrices) : null;

        const providerInfo = resolveProvider(config.type);
        const displayName = typeof config.name === "string" ? config.name.trim() : "";
        const channelName = displayName || UNNAMED_CHANNEL_LABEL;
        const channelRef = await buildChannelRef(row.key);
        const channelItem: ChannelItem = {
            // 不传渠道标识本身，只传不可逆短摘要（见 channel-ref.ts 的说明）
            channelRef,
            // 未配 name 时用中性占位，**不回落成 row.key**：
            // 渠道标识泄露等于把绕过计费的钥匙递出去（STAGE3_CONTRACT.md:143）
            channelName,
            // type 用于前端显示图标，不是敏感信息
            channelType: typeof config.type === "string" ? config.type : "unknown",
            tag: buildTag(channelRef, channelName, Boolean(displayName)),
            modelCount: models.length,
            minInputPrice,
            models,
        };

        const bucket = grouped.get(providerInfo.provider);
        if (bucket) {
            bucket.channels.push(channelItem);
        } else {
            grouped.set(providerInfo.provider, {
                order: providerInfo.order,
                channels: [channelItem],
            });
        }
    }

    // 排序：供应商按内置顺序，渠道按模型数从多到少（更强的渠道排前面）
    const providers = Array.from(grouped.entries())
        .map(([provider, bucket]) => ({
            provider,
            order: bucket.order,
            channels: bucket.channels.sort((a, b) => b.modelCount - a.modelCount),
        }))
        .sort((a, b) => a.order - b.order)
        .map(({ order, ...rest }) => rest);

    return c.json({
        success: true,
        data: { providers },
    });
};