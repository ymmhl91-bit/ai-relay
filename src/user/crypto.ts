/**
 * 用户体系 - 密码与会话令牌加密工具
 *
 * 全部基于 WebCrypto（crypto.subtle），不引入任何第三方依赖。
 * 密码哈希格式：pbkdf2$<iterations>$<saltHex>$<hashHex>
 */

// 迭代次数：兼顾 Workers CPU 时间限制与暴力破解成本
export const PBKDF2_ITERATIONS = 100000;

const PBKDF2_HASH = "SHA-256";
const PBKDF2_KEY_LENGTH_BITS = 256;
const PBKDF2_PREFIX = "pbkdf2";
const SALT_BYTES = 16;
const HASH_BYTES = PBKDF2_KEY_LENGTH_BITS / 8;
const SESSION_TOKEN_BYTES = 32;
// 防御异常 stored 值：迭代次数必须在合理区间内才继续计算
const MIN_ACCEPTED_ITERATIONS = 1;
const MAX_ACCEPTED_ITERATIONS = 10_000_000;

const toHex = (bytes: Uint8Array): string => {
    return Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
};

// 严格解析 hex：非法字符或奇数长度返回 null，不做静默截断
const fromHex = (hex: string): Uint8Array | null => {
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
        return null;
    }

    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }

    return bytes;
};

const derivePasswordBits = async (
    password: string,
    salt: Uint8Array,
    iterations: number
): Promise<Uint8Array> => {
    const keyMaterial = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        PBKDF2_PREFIX,
        false,
        ["deriveBits"]
    );

    const bits = await crypto.subtle.deriveBits(
        {
            name: "PBKDF2",
            hash: PBKDF2_HASH,
            salt,
            iterations,
        },
        keyMaterial,
        PBKDF2_KEY_LENGTH_BITS
    );

    return new Uint8Array(bits);
};

// 恒定时间比较：逐字节 XOR 累积，长度不同也无法提前暴露差异位置
const constantTimeEqual = (left: Uint8Array, right: Uint8Array): boolean => {
    if (left.length !== right.length) {
        return false;
    }

    let diff = 0;
    for (let i = 0; i < left.length; i++) {
        diff |= left[i] ^ right[i];
    }

    return diff === 0;
};

// 生成密码哈希字符串
export async function hashPassword(password: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const hash = await derivePasswordBits(password, salt, PBKDF2_ITERATIONS);

    return [
        PBKDF2_PREFIX,
        String(PBKDF2_ITERATIONS),
        toHex(salt),
        toHex(hash),
    ].join("$");
}

// 校验密码：格式非法一律返回 false，不抛异常
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
    if (typeof stored !== "string" || typeof password !== "string") {
        return false;
    }

    const parts = stored.split("$");
    if (parts.length !== 4) {
        return false;
    }

    const [prefix, iterationsText, saltHex, hashHex] = parts;
    if (prefix !== PBKDF2_PREFIX) {
        return false;
    }

    const iterations = Number(iterationsText);
    if (
        !Number.isInteger(iterations)
        || iterations < MIN_ACCEPTED_ITERATIONS
        || iterations > MAX_ACCEPTED_ITERATIONS
    ) {
        return false;
    }

    const salt = fromHex(saltHex);
    const expectedHash = fromHex(hashHex);
    if (!salt || salt.length !== SALT_BYTES || !expectedHash || expectedHash.length !== HASH_BYTES) {
        return false;
    }

    let actualHash: Uint8Array;
    try {
        actualHash = await derivePasswordBits(password, salt, iterations);
    } catch (error) {
        console.error("Failed to derive password bits:", error);
        return false;
    }

    return constantTimeEqual(actualHash, expectedHash);
}

// 生成 32 字节随机会话 token（hex，64 字符），仅返回明文
export function generateSessionToken(): string {
    return toHex(crypto.getRandomValues(new Uint8Array(SESSION_TOKEN_BYTES)));
}

// 会话 token 入库前做 SHA-256，数据库泄露也无法直接复用会话
export async function hashSessionToken(token: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return toHex(new Uint8Array(digest));
}