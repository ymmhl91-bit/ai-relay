import { Context } from "hono";
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

import { CommonErrorResponse, CommonSuccessfulResponse } from "../model";
import {
    MAX_REWARD_RAW,
    getInviteRewardConfig,
    saveInviteRewardConfig,
} from "../user/invite_config";

/**
 * 邀请返利全局配置（USER_V3_INVITE_ANNOUNCEMENT_CONTRACT.md 4.2）
 *
 * 接口收「元」，落库转原始单位（1 元 = 1e9），避免管理员手算九位数。
 */

const RAW_UNITS_PER_YUAN = 1e9;

const toRaw = (yuan: number): number => Math.round(yuan * RAW_UNITS_PER_YUAN);
const toYuan = (raw: number): number => raw / RAW_UNITS_PER_YUAN;

const rewardViewSchema = z.object({
    newUserRewardRaw: z.number().int(),
    newUserRewardYuan: z.number(),
    inviterRewardRaw: z.number().int(),
    inviterRewardYuan: z.number(),
    // 累计上限：0 表示不限制
    capRaw: z.number().int(),
    capYuan: z.number(),
});

// GET /api/admin/invite/rewards
export class InviteRewardGetEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Get invite reward configuration",
        responses: {
            ...CommonSuccessfulResponse(rewardViewSchema),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const config = await getInviteRewardConfig(c);

        return {
            success: true,
            data: {
                newUserRewardRaw: config.newUserRewardRaw,
                newUserRewardYuan: toYuan(config.newUserRewardRaw),
                inviterRewardRaw: config.inviterRewardRaw,
                inviterRewardYuan: toYuan(config.inviterRewardRaw),
                capRaw: config.capRaw,
                capYuan: toYuan(config.capRaw),
            },
        } as CommonResponse;
    }
}

type RewardBody = {
    new_user_reward_yuan?: unknown;
    inviter_reward_yuan?: unknown;
    cap_yuan?: unknown;
};

// POST /api/admin/invite/rewards
export class InviteRewardUpdateEndpoint extends OpenAPIRoute {
    schema = {
        tags: ["Admin API"],
        summary: "Update invite reward configuration",
        request: {
            body: {
                content: {
                    "application/json": {
                        schema: z.object({
                            new_user_reward_yuan: z.number().nonnegative(),
                            inviter_reward_yuan: z.number().nonnegative(),
                            // 不传表示「保持当前值」；传 0 表示显式关闭上限
                            cap_yuan: z.number().nonnegative().optional(),
                        }),
                    },
                },
            },
        },
        responses: {
            ...CommonSuccessfulResponse(rewardViewSchema),
            ...CommonErrorResponse,
        },
    };

    async handle(c: Context<HonoCustomType>) {
        const body = await c.req.json<RewardBody>().catch(() => ({} as RewardBody));

        const newUserYuan = Number(body.new_user_reward_yuan);
        const inviterYuan = Number(body.inviter_reward_yuan);

        if (!Number.isFinite(newUserYuan) || newUserYuan < 0) {
            return c.text("new_user_reward_yuan must be a non-negative number", 400);
        }
        if (!Number.isFinite(inviterYuan) || inviterYuan < 0) {
            return c.text("inviter_reward_yuan must be a non-negative number", 400);
        }

        // 上限：不传则沿用当前值（避免老前端调接口时把上限悄悄重置成默认）
        let capYuan: number;
        if (body.cap_yuan === undefined || body.cap_yuan === null) {
            const current = await getInviteRewardConfig(c);
            capYuan = toYuan(current.capRaw);
        } else {
            capYuan = Number(body.cap_yuan);
            if (!Number.isFinite(capYuan) || capYuan < 0) {
                return c.text("cap_yuan must be a non-negative number", 400);
            }
        }

        const newUserRaw = toRaw(newUserYuan);
        const inviterRaw = toRaw(inviterYuan);
        const capRaw = toRaw(capYuan);

        if (newUserRaw > MAX_REWARD_RAW || inviterRaw > MAX_REWARD_RAW || capRaw > MAX_REWARD_RAW) {
            return c.text("reward must not exceed 1,000,000 CNY", 400);
        }

        // 自洽校验：单次发放金额超过上限时，上限永远不可能被满足，
        // 结果就是任何注册都会被拒。与其让管理员事后发现「谁都注册不了」，
        // 不如保存时就拒绝，并在错误里说清哪个值超标。
        if (capRaw > 0) {
            const perInvite = newUserRaw + inviterRaw;
            if (perInvite > capRaw) {
                return c.text(
                    `单次发放合计（${toYuan(perInvite)} 元）超过上限（${toYuan(capRaw)} 元），这样任何注册都会被拒`,
                    400
                );
            }
        }

        const saved = await saveInviteRewardConfig(c, {
            newUserRewardRaw: newUserRaw,
            inviterRewardRaw: inviterRaw,
            capRaw,
        });

        return {
            success: true,
            data: {
                newUserRewardRaw: saved.newUserRewardRaw,
                newUserRewardYuan: toYuan(saved.newUserRewardRaw),
                inviterRewardRaw: saved.inviterRewardRaw,
                inviterRewardYuan: toYuan(saved.inviterRewardRaw),
                capRaw: saved.capRaw,
                capYuan: toYuan(saved.capRaw),
            },
        } as CommonResponse;
    }
}