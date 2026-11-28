import { Context } from "hono";

/**
 * 用户侧兑换码（见 USER_FRONTEND_V2_CONTRACT.md 3.3）
 *
 * 只支持「加额度」，不做并发数与试用权限——原因写在契约 1.2 节。
 *
 * 三条关键设计：
 * 1. 原子核销：条件更新 `WHERE used_count < max_uses`，靠 changes === 0 判断被抢。
 *    先查后写的写法在并发下会把一个码用两次。
 * 2. 额度同步：users.quota_total 与 api_token.value 里的 total_quota 必须一起加。
 *    只加 users 的话，Key 的额度还是旧的，用户加了钱照样 402。
 * 3. 无限额度不核销：quota_total === -1 时直接返回成功但不消耗码，白吃不用户的码。
 */

const MAX_CODE_LENGTH = 128;
// 单次兑换上限：防止把 amount 写成天文数字直接击穿计费
const MAX_REDEEM_AMOUNT = 1e15;
const UNLIMITED_QUOTA = -1;

const fail = (
    c: Context<HonoCustomType>,
    message: string,
    status: 400 | 401 | 404
) => {
    return c.json({ success: false, message }, status);
};

type RedeemBody = { code?: unknown };

type RedemptionRow = {
    code: string;
    amount: number | null;
    max_uses: number | null;
    used_count: number | null;
    expires_at: string | null;
};

// POST /api/user/redeem
export const redeemCode = async (c: Context<HonoCustomType>) => {
    const currentUser = c.get("currentUser");
    if (!currentUser) {
        return fail(c, "未登录或会话已过期", 401);
    }

    let body: RedeemBody;
    try {
        body = await c.req.json<RedeemBody>();
    } catch {
        return fail(c, "请求体不是合法的 JSON", 400);
    }

    const rawCode = typeof body.code === "string" ? body.code.trim() : "";
    if (!rawCode) {
        return fail(c, "请输入兑换码", 400);
    }
    if (rawCode.length > MAX_CODE_LENGTH) {
        return fail(c, "兑换码格式不正确", 400);
    }

    // 大小写敏感：与参考图「兑换码区分大小写」一致，不做 toUpperCase
    const row = await c.env.DB.prepare(
        `SELECT code, amount, max_uses, used_count, expires_at
         FROM redemption_code WHERE code = ?`
    ).bind(rawCode).first<RedemptionRow>();

    if (!row?.code) {
        return fail(c, "兑换码不存在", 400);
    }

    if (row.expires_at) {
        const expiresAtMs = Date.parse(row.expires_at);
        if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
            return fail(c, "兑换码已过期", 400);
        }
    }

    const amount = Math.round(Number(row.amount) || 0);
    if (amount <= 0 || amount > MAX_REDEEM_AMOUNT) {
        return fail(c, "兑换码金额异常，请联系管理员", 400);
    }

    // 当前用户额度：从会话里的用户记录读（它来自 users 表的最新一行）
    const currentQuota = Math.round(Number(currentUser.quota_total) || 0);

    // 无限额度：不加额度，也不核销兑换码——不能让用户的码白费
    if (currentQuota === UNLIMITED_QUOTA) {
        return c.json({
            success: true,
            data: {
                amount: 0,
                quotaTotal: UNLIMITED_QUOTA,
                notConsumed: true,
                message: "当前账号已是无限额度，兑换码未消耗",
            },
        });
    }

    // 原子核销：条件更新，被抢时 changes === 0
    const consumeResult = await c.env.DB.prepare(
        `UPDATE redemption_code
         SET used_count = used_count + 1, updated_at = datetime('now')
         WHERE code = ? AND used_count < max_uses`
    ).bind(rawCode).run();

    if (!consumeResult.meta?.changes) {
        // 条件没命中：要么已被用完，要么恰好被并发请求抢先，两种都按「用完」回复
        return fail(c, "兑换码已被用完", 400);
    }

    try {
        // 额度必须三处同步 +amount，否则任一处不同步都会让用户「加了钱还是不能用」
        await c.env.DB.batch([
            c.env.DB.prepare(
                `UPDATE users
                 SET quota_total = quota_total + ?, updated_at = datetime('now')
                 WHERE id = ? AND quota_total != ?`
            ).bind(amount, currentUser.id, UNLIMITED_QUOTA),

            // Key 的 total_quota 在 value(JSON) 里，用 json_extract 做原子加法。
            // total_quota = -1 的 Key 不动（那是无限额度）
            c.env.DB.prepare(
                `UPDATE api_token
                 SET value = json_set(
                         value,
                         '$.total_quota',
                         json_extract(value, '$.total_quota') + ?
                     ),
                     updated_at = datetime('now')
                 WHERE owner_user_id = ?
                   AND json_extract(value, '$.total_quota') != ?`
            ).bind(amount, currentUser.id, UNLIMITED_QUOTA),
        ]);
    } catch (error) {
        // 加了额度失败就把码退回去，不能既吃掉码又没到账
        console.error("Redeem quota update failed, rolling back code:", error);
        try {
            await c.env.DB.prepare(
                `UPDATE redemption_code
                 SET used_count = used_count - 1, updated_at = datetime('now')
                 WHERE code = ? AND used_count > 0`
            ).bind(rawCode).run();
        } catch (rollbackError) {
            console.error("Redeem rollback failed (manual fix needed):", rollbackError);
        }
        return fail(c, "兑换失败，兑换码未消耗，请稍后重试", 400);
    }

    // 回读线上真实额度，不用内存里算出来的数字——那张表可能被别的请求改过
    const updated = await c.env.DB.prepare(
        `SELECT quota_total FROM users WHERE id = ?`
    ).bind(currentUser.id).first<{ quota_total: number | null }>();

    const quotaTotal = Math.round(Number(updated?.quota_total) || 0);

    return c.json({
        success: true,
        data: {
            amount,
            quotaTotal,
        },
    });
};