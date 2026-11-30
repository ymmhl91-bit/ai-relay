# 计费单位换算：真相与事故

> 2026-11-30。由「缓存价格没写，并且查一下代码看一下单位换算的公式」触发。

---

## 1. 结论先行

**本站定价表里的 `input` / `output` / `cache_write` / `cache_read`，
在「管理员定价页」和「用户模型广场」上被当作 `元/百万token × 1000` 显示，
但在真实计费里却被当成 `元/百万token` 直接使用。**

两者相差 **1000 倍**。真实扣费是按后者的 1000 倍执行的。

即：页面写着 `¥0.18 / 1M tokens`，实际扣的是 `¥180 / 1M tokens`。

---

## 2. 证据链（三处独立，互不依赖）

### 证据 A：真实日志反算，完全吻合

`/api/admin/logs` 的 `id=4`：

```
promptTokens     = 4387
completionTokens = 14
cachedTokens     = 3566
costRaw          = 845,660,000
model            = gpt-6.2-sol （库中 input=180, output=4000, 无缓存配置）
```

按 `src/admin/token_utils.ts` 的实际代码：

```
inputCost  = 4387 × 180  × 1000 =   789,660,000
outputCost = 14   × 4000 × 1000 =    56,000,000
cachedTokens 有值，但 gpt-6.2-sol 未配 cache → cacheRate=undefined → cacheCost=0
合计                              =   845,660,000  ← 与 costRaw 完全相等
```

这是**最强证据**：不是推算，是账对上了。

### 证据 B：价目展示层是 `/1000`

`src/user/models_api.ts:44`

```ts
// 原始计费单位（1 元 / M token = 1000）→ 元 / 百万 token
const toYuanPerMillion = (raw: unknown): number | null => raw / 1000;
```

管理员定价页 `Pricing.tsx` 的 `estimatedCostVolume` 文案是
`${{cost}} / 1M tokens`，直接吐库里的原始数字加 6 位小数，
同样把库里数字当作「元/M × 1000」。

### 证据 C：计费层是 `×1000`，没有 `/1000`

`src/billing.ts:36`

```ts
export const calculateTokenRateCostRaw = (tokens, rate) =>
    normalizeRawBillingAmount(tokens * rate * LEGACY_TO_RAW_FACTOR);
//                                      ^^^^^^^^^^^^^^^^^^^^^ = 1000
```

`getPricing()` 直接把库里对象原样返回，**没有任何缩放**；
`calculateUsageCost()` 把 `pricing.input` 原样传给 `calculateTokenRateCostRaw`。

所以 `rate` 被当成「元/M」，而展示层当成「元/M × 1000」。

---

## 3. 单位到底是什么

`BILLING_RAW_SCALE = 1e9`，即 **1 元 = 1,000,000,000 原始单位**。

设 `rate` 为库中数字，`tokens` 为 token 数：

```
花费（元） = tokens × rate × 1000 / 1e9
           = tokens × rate / 1e6
```

代入 `tokens = 1,000,000`（即 1M）：

```
花费 = 1e6 × rate / 1e6 = rate 元
```

**所以 `rate` 的数值本身就等于「元 / 百万 token」，一个字都不差。**

`rate = 1` → 1M token 花 **1.00 元**。（已用脚本实算验证）

### 反证：如果 rate 真是「元/M × 1000」

那 `rate=180` 应该表示 0.18 元/M。但计费算出来是 180 元/M。
差的这 1000 倍，就是 `LEGACY_TO_RAW_FACTOR` 被用错了地方。

---

## 4. 全表体检（21 条配置，全是 1000 倍）

| 模型 | 库中 rate | 页面显示 | **实际计费** | 应为 |
|---|---|---|---|---|
| gpt-6.1-sol | 180 | ¥0.18/M | **¥180/M** | ¥0.18 |
| gpt-6.2-sol | 180 | ¥0.18/M | **¥180/M** | ¥0.18 |
| gpt-6-astra | 3600 | ¥3.60/M | **¥3600/M** | ¥3.60 |
| trae-cn/glm-5.3 | 1600 | ¥1.60/M | **¥1600/M** | ¥1.60（官方 8×0.2） |
| trae-cn/kimi-k3.1-pro | 2600 | ¥2.60/M | **¥2600/M** | ¥2.60（官方 13×0.2） |
| trae-cn/minimax-m3.1-flash | 200 | ¥0.20/M | **¥200/M** | ¥0.20（官方 1×0.2） |

**注意：这 4 条 gpt 是主人早先自己定的，说明这个 bug 在初始提交
`161ff1e` 就存在（`git show 161ff1e:src/billing.ts` 已核对），
不是本次定价引入的。** 我只是接手时没有质疑它，反而拿它当基准去
「验证」自己的公式，于是连续两次自证通过——这是我这轮最该记的教训。

---

## 5. 修复方案（选择 A，改一处公式）

**改 `calculateTokenRateCostRaw`，去掉多乘的 1000。**

```ts
// 改前
tokens * rate * 1000
// 改后
tokens * rate
```

为什么选这个方向，而不是「把 21 条数据全 ÷1000」：

1. 展示层、契约文档、`PRICING_2026-11-30.md`、缓存注释，
   **全都按「raw = 元/M × 1000」写的**。改公式只需动一处，全表自洽。
2. 库里 21 条数字不用动，包括主人自己定的 4 条 gpt——
   它们原本的意图（sol 卖 0.18 元/M）修好后**自动正确**。
3. 反向改数据，要同时改 21 条全局配置 + 可能存在的渠道级 `model_pricing`，
   漏一处就继续错。

`resolveCacheRate` 的折中公式 **不用改**，它本来就是对的：

```
sol: 写 1000, 读 80  → (1000+80)/2 × 0.7 = 378
378 在新公式下 → 1M token 花 0.378 元 ✓ 与注释「0.378 元/M」一致
```

---

## 6. 实际损失评估

线上真实用户只有 1 个（`mhl_ym@163.com`，`quotaTotal=-1` 无限额度，
`quotaUsed=0`，`tokenCount=0`）。

日志 `id=1..4` 全是管理端测试请求。**没有任何真实用户被多扣过钱。**

---

## 7. 缓存价怎么补（关键：不能只填一侧）

`resolveCacheRate` 为：

```ts
blended = ((cache_write ?? cache_read) + (cache_read ?? cache_write)) / 2 × 0.7
```

- 只填 `cache_read` → 另一侧按同值代入 → 退化成 `cache_read × 0.7`
- 两侧都填 → 取平均再 × 0.7

由于 `cached_tokens` 在 OpenAI 协议里指的是**命中缓存的读取量**，
填 `cache_write` 会把写入价（通常是读价的 10~100 倍）拉进平均值，
导致缓存收费显著高于「官方读价 × 0.2」。

**因此本轮按以下口径补：**

```
cache_read  = 官方缓存读价 × 0.2 × 1000
cache_write = 不填（留空，避免把高价写入拉进平均）
```

实际效果 = `官方缓存读价 × 0.2 × 0.7` = 官方读价的 **0.14 倍**。
比 0.2 保守（更便宜），不会亏到用户，但确实低于「0.2 倍」的字面要求。

**若要精确等于官方读价 ×0.2，需把折中系数 0.7 调整或改为只用 read 价。**
这是产品口径问题，需主人拍板。

---

## 8. 待办

- [ ] 修 `calculateTokenRateCostRaw`
- [ ] 写测试钉住「rate=180 → 1M token = 0.18 元」
- [ ] 补缓存读价
- [ ] 顺带排查 `request` 按次模式的 `legacyBillingAmountToRaw`
      （`v × 1000`，若 v 是元则同样错 1e6 倍；当前无 request 配置）
