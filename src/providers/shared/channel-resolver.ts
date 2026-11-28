import { Context } from "hono"
import { getApiKeyFromHeaders, fetchTokenData, fetchChannelsForToken } from "./auth"
import { RouteId, getRoutePolicy } from "./route-policy"
import { findChannelModelMapping, getJsonSetting } from "../../utils"
import { CONSTANTS } from "../../constants"
import { TokenUtils } from "../../admin/token_utils"
import { writeRequestLog } from "../../admin/request_log"
import { normalizeChannelConfig } from "../../channel-config"
import { checkWindowLimits, checkTokenExpiry, checkModelWhitelist } from "./token-limits"
import {
    buildUsageRequestMetadata,
    hashTokenKey,
    writeUsageFailureEvent,
    writeUsageSuccessEvent,
} from "../../analytics/usage-logger"

export type ResolvedChannelCandidate = {
    key: string
    config: ChannelConfig
    mapping: ChannelModelMapping
}

export type ChannelResolution = {
    channels: ResolvedChannelCandidate[]
    initialChannel: ResolvedChannelCandidate
    requestBody: any
    saveUsage: (usage: Usage) => Promise<void>
    logFailure: (errorCode: string, errorSummary?: string) => void
    trackingState: RequestTrackingState
    setActiveChannel: (channel: ResolvedChannelCandidate) => void
}

export const pickHighestPriorityChannel = (
    channels: ResolvedChannelCandidate[]
): ResolvedChannelCandidate => {
    const maxWeight = channels.reduce((highest, current) => {
        return Math.max(highest, current.config.weight ?? 0);
    }, 0);
    const highestPriorityChannels = channels.filter((channel) => {
        return (channel.config.weight ?? 0) === maxWeight;
    });
    const randomIndex = Math.floor(Math.random() * highestPriorityChannels.length);
    return highestPriorityChannels[randomIndex];
}

export const resolveChannel = async (
    c: Context<HonoCustomType>,
    routeId: RouteId
): Promise<ChannelResolution | Response> => {
    const apiKey = getApiKeyFromHeaders(c);
    if (!apiKey) {
        return c.text("Authorization header or x-api-key not found", 401);
    }

    const tokenInfo = await fetchTokenData(c, apiKey);
    if (!tokenInfo) {
        return c.text("Invalid API key", 401);
    }

    const { tokenData, usage, ownerUserId } = tokenInfo;

    // Key 级限制：过期检查放最前，纯内存、代价为零。
    // 模型白名单在解析出 requestedModel 之后再查（见下方），避免为了拿 model 先解析 JSON。
    const expiryCheck = checkTokenExpiry(tokenData);
    if (!expiryCheck.ok) {
        return c.text(expiryCheck.message, expiryCheck.status);
    }

    const channelsResult = await fetchChannelsForToken(c, tokenData);

    if (!channelsResult.results || channelsResult.results.length === 0) {
        return c.text("No available channels for this token", 401);
    }

    let requestBody: any;
    try {
        requestBody = await c.req.json();
    } catch (error) {
        return c.text("Invalid JSON body", 400);
    }
    const requestedModel = requestBody.model;
    if (!requestedModel) {
        return c.text("Model is required", 400);
    }

    // 模型白名单：拿到 requestedModel 就能判断，不需要查库
    const modelCheck = checkModelWhitelist(tokenData, String(requestedModel));
    if (!modelCheck.ok) {
        return c.text(modelCheck.message, modelCheck.status);
    }

    const policy = getRoutePolicy(routeId);
    const allowedTypes = policy.allowedTypes;

    let availableChannels: ResolvedChannelCandidate[] = [];
    let hasDisabledMatchingChannel = false;

    for (const row of channelsResult.results) {
        const config = (() => {
            try {
                return normalizeChannelConfig(JSON.parse(row.value) as ChannelConfig);
            } catch {
                return null;
            }
        })();
        if (!config) {
            console.error(`Invalid channel config for key: ${row.key}`);
            continue;
        }

        if (allowedTypes && (!config.type || !allowedTypes.includes(config.type))) {
            continue;
        }

        const mapping = findChannelModelMapping(config, requestedModel);
        if (!mapping) {
            continue;
        }

        if (!config.enabled) {
            hasDisabledMatchingChannel = true;
            continue;
        }

        availableChannels.push({
            key: row.key,
            config: config,
            mapping,
        });
    }

    if (availableChannels.length === 0) {
        if (hasDisabledMatchingChannel) {
            return c.text(`No enabled channels available for model: ${requestedModel}. Please enable a channel first.`, 503);
        }
        return c.text(`Model not supported: ${requestedModel}. Please configure models.`, 400);
    }

    const requestedChannelKey = c.req.raw.headers.get('x-channel-key')?.trim();
    if (requestedChannelKey) {
        const hasTokenAccessToChannel = channelsResult.results.some((row) => row.key === requestedChannelKey);
        if (!hasTokenAccessToChannel) {
            return c.text(`Token is not allowed to use channel: ${requestedChannelKey}`, 403);
        }

        const selectedChannel = availableChannels.find((channel) => channel.key === requestedChannelKey);
        if (!selectedChannel) {
            return c.text(`Channel does not support this route or model: ${requestedChannelKey}`, 400);
        }

        availableChannels = [selectedChannel];
    }

    if (!TokenUtils.hasRemainingQuota(tokenData.total_quota, usage)) {
        // 一次性读取全局定价，避免对每个渠道重复查询
        const globalPricing = await getJsonSetting<Record<string, ModelPricing>>(c, CONSTANTS.MODEL_PRICING_KEY);
        const freeChannels = await Promise.all(
            availableChannels.map(async (channel) => ({
                channel,
                requiresPaidQuota: await TokenUtils.modelRequiresPaidQuota(c, requestedModel, channel.config, globalPricing),
            }))
        );

        availableChannels = freeChannels
            .filter((item) => !item.requiresPaidQuota)
            .map((item) => item.channel);

        if (availableChannels.length === 0) {
            return c.text("Quota exceeded for paid models", 402);
        }
    }

    // 滚动窗口限额：仅在 Key 真配了 limit_* 时才查库，未配限额的 Key 零额外开销
    const windowCheck = await checkWindowLimits(c, apiKey, tokenData);
    if (!windowCheck.ok) {
        return c.text(windowCheck.message, windowCheck.status);
    }

    const selectedChannel = pickHighestPriorityChannel(availableChannels);
    const trackingState: RequestTrackingState = {
        retryCount: 0,
    };
    const requestStartedAt = Date.now();
    const tokenHash = await hashTokenKey(apiKey);
    const tokenName = tokenData.name?.trim() || "未命名令牌";
    const requestMetadata = buildUsageRequestMetadata(c);
    const usageContext = {
        routeId,
        tokenHash,
        tokenName,
        channelKey: selectedChannel.key,
        providerType: selectedChannel.config.type || "unknown",
        requestedModel,
        upstreamModel: selectedChannel.mapping.id,
        streamMode: requestBody.stream ? "stream" as const : "sync" as const,
        requestId: requestMetadata.requestId,
        traceId: requestMetadata.traceId,
        clientIp: requestMetadata.clientIp,
        userAgent: requestMetadata.userAgent,
        country: requestMetadata.country,
        region: requestMetadata.region,
        city: requestMetadata.city,
        colo: requestMetadata.colo,
        timezone: requestMetadata.timezone,
        startedAt: requestStartedAt,
        trackingState,
    };
    let usageLogState: "idle" | "processing" | "done" = "idle";
    let activeChannel = selectedChannel;

    const setActiveChannel = (channel: ResolvedChannelCandidate) => {
        activeChannel = channel;
        usageContext.channelKey = channel.key;
        usageContext.providerType = channel.config.type || "unknown";
        usageContext.upstreamModel = channel.mapping.id;
    };

    const saveUsage = async (usage: Usage) => {
        if (usageLogState !== "idle") {
            return;
        }

        usageLogState = "processing";
        try {
            const costResult = await TokenUtils.processUsage(
                c,
                apiKey,
                requestedModel,
                activeChannel.key,
                activeChannel.config,
                usage
            );

            if (costResult.quotaExceeded) {
                writeUsageFailureEvent(c, usageContext, {
                    errorCode: "quota_exceeded",
                    errorSummary: `Usage charge rejected: token quota exceeded (cost: ${costResult.totalCost})`,
                });
            } else {
                writeUsageSuccessEvent(c, usageContext, usage, costResult);
            }
            // 请求日志：只记元数据，不记正文。尽力而为，失败绝不影响主流程
            const cachedTokensRaw = (usage as {
                prompt_tokens_details?: { cached_tokens?: number } | null;
            }).prompt_tokens_details?.cached_tokens;
            const promptTokensRaw = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null;
            const completionTokensRaw = typeof usage.completion_tokens === "number" ? usage.completion_tokens : null;
            const totalTokensRaw = typeof usage.total_tokens === "number"
                ? usage.total_tokens
                : (promptTokensRaw !== null && completionTokensRaw !== null
                    ? promptTokensRaw + completionTokensRaw
                    : null);
            await writeRequestLog(c, {
                userId: ownerUserId && ownerUserId !== "system" ? ownerUserId : null,
                apiKey,
                model: requestedModel,
                channelKey: activeChannel.key,
                promptTokens: promptTokensRaw,
                completionTokens: completionTokensRaw,
                // 上游没返回 cached_tokens 时必须为 null，绝不写 0（0 = 确实没命中）
                cachedTokens: typeof cachedTokensRaw === "number" ? cachedTokensRaw : null,
                totalTokens: totalTokensRaw,
                costRaw: costResult.totalCost || 0,
                stream: usageContext.streamMode === "stream",
                status: costResult.quotaExceeded ? 402 : 200,
                latencyMs: Date.now() - requestStartedAt,
                // 无法区分上游与中转耗时，如实留空而不是编造
                upstreamLatencyMs: null,
                errorCode: costResult.quotaExceeded ? "quota_exceeded" : null,
            });
            usageLogState = "done";
        } catch (error) {
            usageLogState = "idle";
            console.error('Error processing usage:', error);
        }
    };

    const logFailure = (errorCode: string, errorSummary?: string) => {
        if (usageLogState === "done") {
            return;
        }

        writeUsageFailureEvent(c, usageContext, { errorCode, errorSummary });
    };

    return {
        channels: availableChannels,
        initialChannel: selectedChannel,
        requestBody,
        saveUsage,
        logFailure,
        trackingState,
        setActiveChannel,
    };
}