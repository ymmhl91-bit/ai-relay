/**
 * 渠道对外引用（channelRef）
 *
 * 背景：既有安全约束要求「channel_keys 绝不出现在任何响应里」。
 * 但用户侧 v2 需要让用户「选一个供应商」再创建 Key，前端必须有个可回传的标识。
 *
 * 解法：不传渠道标识本身，传它的不可逆短摘要。
 * - 单向哈希，不可反推出 channel_config.key
 * - 稳定：同一个渠道每次算出来一样，前端可以据此做选中态与提交
 * - 不是密钥：即使泄露也只能「指认某个渠道」，拿不到任何凭据
 *
 * 取 8 字节（16 个 hex 字符）：碰撞概率在渠道数量级（个位数到几十）下可以忽略。
 */

const REF_BYTES = 8;

const toHex = (bytes: Uint8Array): string => {
    return Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
};

export const buildChannelRef = async (channelKey: string): Promise<string> => {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`relay-channel-ref:${channelKey}`)
    );

    return toHex(new Uint8Array(digest).slice(0, REF_BYTES));
};

// 批量算 ref：渠道数量少（个位数到几十），逐个 await 足够，不必并发编排
export const buildChannelRefMap = async (
    channelKeys: string[]
): Promise<Map<string, string>> => {
    const map = new Map<string, string>();

    for (const channelKey of channelKeys) {
        map.set(channelKey, await buildChannelRef(channelKey));
    }

    return map;
};