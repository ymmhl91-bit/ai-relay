# 缓存双价格改造 · 契约

## 背景与关键约束（先读这段）

上游 OpenAI 协议的 usage 只返回 **`cached_tokens` 一个数字**，不区分「缓存写入」和「缓存读取」。
所以无法从 usage 里拆出两类 token 数。

**因此采用保守策略：仍用 `cached_tokens` 一个量，但允许配置两个价格，按较高价计费（防亏）。**

即：`cacheCost = cached_tokens × max(cache_write, cache_read) × 1000`

理由：宁可向用户多算一点，也不要少算导致自己贴钱。用户看到账单偏高可以调低价。

## 工作目录

`/data/user/0/app.operit/files/runtime/identities/identity-1794890223595-2735443b/data/chat_outputs/2026-11-27_20-19-14-317/relay3`

装依赖：`ln -sfn ../relay/node_modules node_modules`（结束删除）

---

## 一、类型定义（`type.d.ts`）

`ModelPricing` 当前是：

```ts
type ModelPricing = {
    billingMode?: PricingBillingMode;
    input?: number;
    output?: number;
    cache?: number;
    request?: number;
}
```

改为（保留 `cache` 以兼容旧配置）：

```ts
type ModelPricing = {
    billingMode?: PricingBillingMode;
    input?: number;
    output?: number;
    /** @deprecated 旧字段，等价于 cache_write 与 cache_read 同时取该值 */
    cache?: number;
    /** 缓存写入单价（元/M token × 1000） */
    cache_write?: number;
    /** 缓存读取单价（元/M token × 1000） */
    cache_read?: number;
    request?: number;
}
```

---

## 二、定价 API（`src/admin/pricing_api.ts`）

### 2.1 zod schema 加两个字段

```ts
const pricingModelSchema = z.object({
    billingMode: pricingBillingModeSchema.optional(),
    input: z.number().optional(),
    output: z.number().optional(),
    cache: z.number().optional(),
    cache_write: z.number().optional(),
    cache_read: z.number().optional(),
    request: z.number().optional(),
});
```

### 2.2 `sanitizePricingConfig` 兼容处理

在现有 `cache` 处理之后追加：

1. 读 `cache_write`、`cache_read` 两个新字段（用同一个 `toPositiveNumber`）
2. **兼容规则**：若新字段都没给但 `cache` 有值 → 自动把 `cache_write` 和 `cache_read` 都填成 `cache` 的值（这样老配置行为不变）
3. 若给了新字段，`cache` 保留原值（不删，供前端展示兼容）
4. `hasVisiblePricing` 计算要把新字段也算进去

写出 `normalizedPricing.cache_write` / `normalizedPricing.cache_read`（仅在 `!== undefined` 时写）

---

## 三、计费逻辑（`src/admin/token_utils.ts`）

### 3.1 有个「是否配置了定价」的判定（约第 80 行）

```ts
|| hasPositivePricingValue(pricing.cache);
```

后面追加：

```ts
|| hasPositivePricingValue(pricing.cache_write)
|| hasPositivePricingValue(pricing.cache_read);
```

### 3.2 两处计费点

**位置 A（约 207-210 行，按次计费分支）：**
```ts
const cacheCost = !isLegacyRequestOnly && usage.cached_tokens && usage.cached_tokens > 0
    ? calculateFixedCostRaw(pricing.cache)
    : 0;
```
改为调用统一的缓存单价函数（见 3.3）。

**位置 B（约 240-243 行，按 token 计费分支）：**
```ts
let cacheCost = 0;
if (hasTokens && usage.cached_tokens && usage.cached_tokens > 0 && pricing.cache) {
    cacheCost = calculateTokenRateCostRaw(usage.cached_tokens, pricing.cache);
}
```
同样改为调用 3.3 的函数。

### 3.3 新增工具函数（放在 `token_utils.ts` 顶部工具区）

```ts
/**
 * 解析出用于计费的缓存单价。
 *
 * 上游只给一个 cached_tokens，不区分写入/读取，所以取两者较高值（防少算亏钱）。
 * 兼容旧配置：只有 cache 时，它同时充当 write 和 read。
 */
const resolveCacheRate = (pricing: Partial<ModelPricing>): number | undefined => {
    const legacy = typeof pricing.cache === "number" && pricing.cache > 0 ? pricing.cache : undefined;
    const write = typeof pricing.cache_write === "number" && pricing.cache_write > 0 ? pricing.cache_write : legacy;
    const read = typeof pricing.cache_read === "number" && pricing.cache_read > 0 ? pricing.cache_read : legacy;

    const candidates = [write, read].filter((v): v is number => typeof v === "number" && v > 0);
    if (candidates.length === 0) {
        return undefined;
    }

    return Math.max(...candidates);
};
```

### 3.4 位置 A（按次计费分支）—— 保持原样不动

```ts
const cacheCost = !isLegacyRequestOnly && usage.cached_tokens && usage.cached_tokens > 0
    ? calculateFixedCostRaw(pricing.cache)
    : 0;
```

**这一处不要改。** 理由：`billingMode === "request"` 是按次收费，`calculateFixedCostRaw(pricing.cache)` 的语义是「有缓存时额外收一笔固定费」，跟按 token 计费是两套逻辑。混改会破坏按次计费的正确性。

汇报里注明「位置 A 未改动，仍按次计费」即可。

### 3.5 位置 B 改写（这是主要路径）

```ts
let cacheCost = 0;
const cacheRate = resolveCacheRate(pricing);
if (hasTokens && usage.cached_tokens && usage.cached_tokens > 0 && cacheRate) {
    cacheCost = calculateTokenRateCostRaw(usage.cached_tokens, cacheRate);
}
```

---

## 四、修复额度常量的 SQL 字面量问题（`src/user/auth_api.ts`）

**当前代码有 bug**：`${DEFAULT_NEW_USER_QUOTA}` 被当成 SQL 字面量插值，实测注册返回 `quotaTotal: 0`。

改为参数绑定。原 SQL：

```ts
SELECT ?1, ?2, ?3, ?4, 'user', 'active', ${DEFAULT_NEW_USER_QUOTA}, ?5
```

改为：

```ts
SELECT ?1, ?2, ?3, ?4, 'user', 'active', ?6, ?5
```

并在 `.bind(...)` 里追加一个参数 `DEFAULT_NEW_USER_QUOTA`（放在最后一位之后不影响 `?5`，因为 `?6` 是独立编号）。

**注意 `.bind` 的参数顺序**：现有是 `bind(userId, email, displayName, passwordHash, inviteCode)`，对应 `?1`~`?5`。
追加 `DEFAULT_NEW_USER_QUOTA` 作为第 6 个参数即可。

同时**导出这个常量**（改成 `export const`），供后续使用。

---

## 五、验收

1. `node node_modules/typescript/bin/tsc --noEmit` 零错误
2. 自检：旧配置只有 `cache: 80` 时，`resolveCacheRate` 返回 `80`
3. 自检：新配置 `cache_write: 100, cache_read: 80` 时，返回 `100`（取大）
4. 自检：都未配时返回 `undefined`

## 六、禁止

- 不改 `src/providers/`、`src/analytics/`、`src/user/token_api.ts`
- 不引入 npm 依赖
- 不动 `wrangler.jsonc`、`.github/`
- 中文注释、4 空格缩进、双引号、分号