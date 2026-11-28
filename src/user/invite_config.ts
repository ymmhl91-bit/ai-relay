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

// 默认：被邀请人 5 元，邀请者 1.5 元（用户需求原文）
export const DEFAULT_INVITE_REWARD_NEW_USER = 5_000_000_000;
export const DEFAULT_INVITE_REWARD_INVITER = 1_500_000_000;

// 上限：1e15 原始单位 = 100 万元，挡住手滑多打几个零
export const MAX_REWARD_RAW = 1e15;

export type InviteRewardConfig = {
    newUserRewardRaw: number;
    inviterRewardRaw: number;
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

// 读取两个全局金额；任一缺失/非法都退回默认值
export const getInviteRewardConfig = async (
    c: Context<HonoCustomType>
): Promise<InviteRewardConfig> => {
    const [newUserRaw, inviterRaw] = await Promise.all([
        getSetting(c, INVITE_REWARD_NEW_USER_KEY),
        getSetting(c, INVITE_REWARD_INVITER_KEY),
    ]);

    return {
        newUserRewardRaw: normalizeReward(newUserRaw, DEFAULT_INVITE_REWARD_NEW_USER),
        inviterRewardRaw: normalizeReward(inviterRaw, DEFAULT_INVITE_REWARD_INVITER),
    };
};

export const saveInviteRewardConfig = async (
    c: Context<HonoCustomType>,
    config: { newUserRewardRaw: number; inviterRewardRaw: number }
): Promise<InviteRewardConfig> => {
    const normalized: InviteRewardConfig = {
        newUserRewardRaw: normalizeReward(config.newUserRewardRaw, DEFAULT_INVITE_REWARD_NEW_USER),
        inviterRewardRaw: normalizeReward(config.inviterRewardRaw, DEFAULT_INVITE_REWARD_INVITER),
    };

    await Promise.all([
        saveSetting(c, INVITE_REWARD_NEW_USER_KEY, String(normalized.newUserRewardRaw)),
        saveSetting(c, INVITE_REWARD_INVITER_KEY, String(normalized.inviterRewardRaw)),
    ]);

    return normalized;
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