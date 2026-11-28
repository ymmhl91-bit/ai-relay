// 用户额度显示工具：原始计费单位 → 元
// 换算关系：1 元 = 1,000,000,000（10 亿）原始单位

const RAW_UNITS_PER_YUAN = 1e9;

/**
 * 把原始计费单位格式化成「x.xx 元」。
 * 常规余额保留 2 位小数；余额极小（不足 0.01 元）时自动升到 4~6 位，
 * 避免 0.003 元被显示成 0.00 元误导用户以为没钱了。
 */
export function formatQuota(raw: number): string {
    if (!Number.isFinite(raw)) {
        return "--";
    }

    const yuan = raw / RAW_UNITS_PER_YUAN;
    const abs = Math.abs(yuan);

    // 恰好为 0 或常规金额：2 位小数
    if (abs === 0 || abs >= 0.01) {
        return `${yuan.toFixed(2)} 元`;
    }

    // 极小余额：先试 4 位，仍显示为 0 再升到 6 位
    const four = yuan.toFixed(4);
    if (Number(four) !== 0) {
        return `${four} 元`;
    }
    return `${yuan.toFixed(6)} 元`;
}