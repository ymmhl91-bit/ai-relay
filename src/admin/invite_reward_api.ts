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
            },
        } as CommonResponse;
    }
}

type RewardBody = {
    new_user_reward_yuan?: unknown;
    inviter_reward_yuan?: unknown;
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

        const newUserRaw = toRaw(newUserYuan);
        const inviterRaw = toRaw(inviterYuan);

        if (newUserRaw > MAX_REWARD_RAW || inviterRaw > MAX_REWARD_RAW) {
            return c.text("reward must not exceed 1,000,000 CNY", 400);
        }

        const saved = await saveInviteRewardConfig(c, {
            newUserRewardRaw: newUserRaw,
            inviterRewardRaw: inviterRaw,
        });

        return {
            success: true,
            data: {
                newUserRewardRaw: saved.newUserRewardRaw,
                newUserRewardYuan: toYuan(saved.newUserRewardRaw),
                inviterRewardRaw: saved.inviterRewardRaw,
                inviterRewardYuan: toYuan(saved.inviterRewardRaw),
            },
        } as CommonResponse;
    }
}