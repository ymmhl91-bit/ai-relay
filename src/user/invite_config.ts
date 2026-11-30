import { Context } from "hono";

import { getSetting, saveSetting } from "../utils";

/**
 * 邀请返利配置（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 第 2 节）
 *
 * 两个全局金额存在既有 settings 表里，不新建表——settings 本来就是
 * key/value 配置表，为两个数字开一张表是浪费。
 *
 * 单位：原始计费单位（1 元 = 1e9）。
 */

export const INVITE_REWARD_NEW_USER_KEY = "invite_reward_new_user";
export const INVITE_REWARD_INVITER_KEY = "invite_reward_inviter";
// 一个邀请码生命周期内累计可发出的额度总额（0 = 不限）
export const INVITE_REWARD_CAP_KEY = "invite_reward_cap";

// 默认：被邀请人 5 元，邀请者 1.5 元（用户需求原文）
export const DEFAULT_INVITE_REWARD_NEW_USER = 5_000_000_000;
export const DEFAULT_INVITE_REWARD_INVITER = 1_500_000_000;
// 默认上限 50 元：按 1.5 元/人算约 33 人，正常使用碰不到，自刷很快就会撞墙
export const DEFAULT_INVITE_REWARD_CAP = 50_000_000_000;

// 上限：1e15 原始单位 = 100 万元，挡住手滑多打几个零
export const MAX_REWARD_RAW = 1e15;

export type InviteRewardConfig = {
    newUserRewardRaw: number;
    inviterRewardRaw: number;
    /** 累计可发出额度上限（原始单位），0 表示不限制 */
    capRaw: number;
};

const normalizeReward = (value: unknown, fallback: number): number => {
    if (typeof value === "number" && Number.isFinite(value)) {
        const rounded = Math.round(value);
        if (rounded < 0) {
            return fallback;
        }
        return Math.min(rounded, MAX_REWARD_RAW);
    }

    if (typeof value === "string" && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
            return normalizeReward(parsed, fallback);
        }
    }

    return fallback;
};

// 读取三个全局金额；任一缺失/非法都退回默认值
export const getInviteRewardConfig = async (
    c: Context<HonoCustomType>
): Promise<InviteRewardConfig> => {
    const [newUserRaw, inviterRaw, capRaw] = await Promise.all([
        getSetting(c, INVITE_REWARD_NEW_USER_KEY),
        getSetting(c, INVITE_REWARD_INVITER_KEY),
        getSetting(c, INVITE_REWARD_CAP_KEY),
    ]);

    return {
        newUserRewardRaw: normalizeReward(newUserRaw, DEFAULT_INVITE_REWARD_NEW_USER),
        inviterRewardRaw: normalizeReward(inviterRaw, DEFAULT_INVITE_REWARD_INVITER),
        // 上限特殊：0 是合法值（表示不限制），不能用 normalizeReward 的「<0 退回默认」
        capRaw: normalizeCap(capRaw),
    };
};

/**
 * 上限归一化。
 *
 * 与金额归一化的差异：这里 0 是**合法**的（表示显式关闭限制），
 * 所以不能复用 normalizeReward —— 它把 0 当有效、负数退默认，逻辑虽然一致，
 * 但语义容易误读，单独写一份更清楚。
 */
const normalizeCap = (value: unknown): number => {
    if (value === null || value === undefined || value === "") {
        return DEFAULT_INVITE_REWARD_CAP;
    }

    const parsed = typeof value === "number" ? value : Number(String(value).trim());
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_INVITE_REWARD_CAP;
    }

    return Math.min(Math.round(parsed), MAX_REWARD_RAW);
};

export const saveInviteRewardConfig = async (
    c: Context<HonoCustomType>,
    config: { newUserRewardRaw: number; inviterRewardRaw: number; capRaw: number }
): Promise<InviteRewardConfig> => {
    const normalized: InviteRewardConfig = {
        newUserRewardRaw: normalizeReward(config.newUserRewardRaw, DEFAULT_INVITE_REWARD_NEW_USER),
        inviterRewardRaw: normalizeReward(config.inviterRewardRaw, DEFAULT_INVITE_REWARD_INVITER),
        capRaw: normalizeCap(config.capRaw),
    };

    await Promise.all([
        saveSetting(c, INVITE_REWARD_NEW_USER_KEY, String(normalized.newUserRewardRaw)),
        saveSetting(c, INVITE_REWARD_INVITER_KEY, String(normalized.inviterRewardRaw)),
        saveSetting(c, INVITE_REWARD_CAP_KEY, String(normalized.capRaw)),
    ]);

    return normalized;
};

/**
 * 统计某个邀请码名下已发出的额度（邀请者返利 + 被邀请人赠送）。
 *
 * 为什么要两者相加：见 INVITE_REWARD_CAP_CONTRACT.md 第 1 节。
 * 只上限邀请者返利挡不住自刷——小号各自拿到的 5 元才是主要支出。
 *
 * 注意统计时机：必须在 INSERT invite_record 之前调用，
 * 否则本次金额会被算进已用额度，等于重复扣减。
 */
export const getInviteUsage = async (
    c: Context<HonoCustomType>,
    inviteCode: string
): Promise<{ inviterRaw: number; inviteeRaw: number; totalRaw: number; usedCount: number }> => {
    const row = await c.env.DB.prepare(
        `SELECT
            COALESCE(SUM(reward_inviter), 0) AS inviter_total,
            COALESCE(SUM(reward_invitee), 0) AS invitee_total,
            COUNT(*) AS used
         FROM invite_record
         WHERE invite_code = ?1`
    ).bind(inviteCode).first<{
        inviter_total: number | null;
        invitee_total: number | null;
        used: number | null;
    }>();

    const inviterRaw = Math.max(0, Math.round(Number(row?.inviter_total) || 0));
    const inviteeRaw = Math.max(0, Math.round(Number(row?.invitee_total) || 0));

    return {
        inviterRaw,
        inviteeRaw,
        totalRaw: inviterRaw + inviteeRaw,
        usedCount: Math.max(0, Math.round(Number(row?.used) || 0)),
    };
};

/**
 * 给 invite_code 补两列：owner_user_id 与 signup_bonus。
 *
 * D1 重复执行 ALTER TABLE ADD COLUMN 会报错，所以必须先用 PRAGMA 检查列是否存在。
 * 与 api_token.owner_user_id 的处理方式保持一致（见 db/index.ts 的 ensureTokenOwnerColumn）。
 */
export async function ensureInviteCodeColumns(c: Context<HonoCustomType>): Promise<void> {
    const tableInfo = await c.env.DB.prepare(
        `PRAGMA table_info(invite_code)`
    ).all<{ name: string }>();

    const columns = new Set((tableInfo.results || []).map((row) => row.name));

    if (!columns.has("owner_user_id")) {
        await c.env.DB.prepare(
            `ALTER TABLE invite_code ADD COLUMN owner_user_id TEXT`
        ).run();
    }

    if (!columns.has("signup_bonus")) {
        await c.env.DB.prepare(
            `ALTER TABLE invite_code ADD COLUMN signup_bonus INTEGER`
        ).run();
    }

    // 部分唯一索引：只约束普通用户码，管理员码 owner 为 NULL 不受影响。
    // 用 CREATE INDEX IF NOT EXISTS，重复执行安全。
    await c.env.DB.prepare(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_code_owner
            ON invite_code (owner_user_id)
            WHERE owner_user_id IS NOT NULL`
    ).run();
}