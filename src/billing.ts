export const BILLING_RAW_SCALE = 1_000_000_000;
export const LEGACY_BILLING_SCALE = 1_000_000;
export const LEGACY_TO_RAW_FACTOR = BILLING_RAW_SCALE / LEGACY_BILLING_SCALE;

export const DEFAULT_BILLING_DISPLAY_DECIMALS = 6;
export const MIN_BILLING_DISPLAY_DECIMALS = 0;
export const MAX_BILLING_DISPLAY_DECIMALS = 9;

export type BillingConfig = {
    displayDecimals: number;
}

const toFiniteNumber = (value: unknown): number => {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === "string" && value.trim().length > 0) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }

    return 0;
};

export const normalizeRawBillingAmount = (value: unknown): number => {
    return Math.max(0, Math.round(toFiniteNumber(value)));
};

export const legacyBillingAmountToRaw = (value: unknown): number => {
    return normalizeRawBillingAmount(toFiniteNumber(value) * LEGACY_TO_RAW_FACTOR);
};

export const calculateTokenRateCostRaw = (tokens: unknown, rate: unknown): number => {
    // rate 的单位与后台定价页、用户模型广场展示口径一致：
    //   页面显示 = rate / 1000（元 / 百万 token），即 rate = 元/M × 1000。
    // 花费（元） = tokens × (rate / 1000) / 1e6
    // raw = 元 × 1e9，故：
    //   raw = tokens × rate / 1000 / 1e6 × 1e9 = tokens × rate
    // 即这里不应再乘 LEGACY_TO_RAW_FACTOR，否则每次请求多收 1000 倍。
    return normalizeRawBillingAmount(toFiniteNumber(tokens) * toFiniteNumber(rate));
};

export const calculateRequestCostRaw = (value: unknown): number => {
    return legacyBillingAmountToRaw(value);
};

export const normalizeBillingDisplayDecimals = (value: unknown): number => {
    const parsed = Math.round(toFiniteNumber(value));

    if (!Number.isFinite(parsed)) {
        return DEFAULT_BILLING_DISPLAY_DECIMALS;
    }

    return Math.min(
        MAX_BILLING_DISPLAY_DECIMALS,
        Math.max(MIN_BILLING_DISPLAY_DECIMALS, parsed)
    );
};

export const normalizeBillingConfig = (value: Partial<BillingConfig> | null | undefined): BillingConfig => {
    return {
        displayDecimals: normalizeBillingDisplayDecimals(value?.displayDecimals),
    };
};