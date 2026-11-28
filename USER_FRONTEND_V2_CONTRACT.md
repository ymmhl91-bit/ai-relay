# 用户侧前端 v2 改造契约（唯一事实来源）

> 状态：实施中。任何实现与本文件冲突，以本文件为准；要改先改本文件。
> 前序契约：USER_SYSTEM_CONTRACT.md（用户体系）、ADMIN_PANEL_CONTRACT.md（日志与统计）
> 本契约只管「用户侧前端 + 其为支撑新增的后端能力」，不动管理员侧既有行为。

---

## 0. 目标形态

用户侧从「只有一个 Key 列表页」升级为一个完整产品：侧边栏 + 顶栏 + 六个页面。

| 页面 | 路由 | 说明 |
|---|---|---|
| 仪表盘 | `/user/dashboard` | 三维度用量：总览 / 按 Key / 按模型 |
| 我的 Key | `/user/tokens` | 列表，金额显示在这里 |
| 创建 Key | `/user/tokens/new` | 独立页面，不是弹窗 |
| 模型广场 | `/user/models` | 按供应商分类展示模型与价格 |
| 兑换码 | `/user/redeem` | 输入兑换码加额度 |
| 账号设置 | `/user/account` | 邮箱、改密码 |

布局约定：
- A：侧边栏列出全部页面入口，可折叠。
- B：顶栏显示当前页面标题 + 右上角头像。
- 头像下拉：邮箱、账号设置、退出登录。

---

## 1. 必须先说清楚的三处取舍（用户已可据此否决）

### 1.1 缓存写入 / 缓存读取无法分开统计

上游（kitool.ai 等）在 usage 里只返回一个 `prompt_tokens_details.cached_tokens`，
**不区分「写入缓存」和「读取缓存」**。

因此：
- 仪表盘只展示一栏「缓存命中 tokens」= `cached_tokens` 之和。
- 「缓存写入」「缓存读取」两栏**不拆分展示**，避免编造数据。
- 模型广场里仍然同时给出缓存写入价与缓存读取价（那是定价，不是用量）。
- 计费按既有折中公式：`(写价 + 读价) / 2 × 0.7`（见 token_utils.resolveCacheRate，不改）。

### 1.2 兑换码只支持「加额度」，不做并发数与试用权限

参考图里兑换码可「增加余额、并发数或试用权限」。本系统：
- **额度兑换**：实现。
- **并发数**：不实现。D1 是最终一致存储，做不出可靠的分布式并发计数；
  真要做必须引入 Durable Object，属于换架构，不在本次范围。
- **试用权限**：不实现。当前没有「权限等级」概念，无法定义「试用」与「正式」的差别。

兑换码表不预留 type 字段，只做额度，避免留下永远不生效的死字段。

### 1.3 单供应商限制只对新 Key 生效

需求 C 要求「创建 Key 时只能选择一个供应商」。
- **新 Key**：`channel_keys` 长度强制为 1。后端校验，前端单选。
- **老 Key**：不动。老 Key 可能是多供应商或「全部渠道」（`channel_keys` 为空数组）。
  强行收窄会让旧 Key 突然报错，属于破坏性变更。
- 列表页对老 Key 标注「多供应商（历史 Key）」。

---

## 2. Key 数据结构扩展

`api_token.value` 的 JSON（`ApiTokenData`）新增四个可选字段。
**全部可选，缺失即不限**，保证老数据零迁移即可用。

```ts
type ApiTokenData = {
    name: string;
    channel_keys: string[];
    total_quota: number;

    // 新增 —— 模型白名单。空数组或缺失 = 不限制
    model_whitelist?: string[];

    // 新增 —— 滚动窗口花费上限，单位是原始计费单位（1 元 = 1e9）
    // 缺失或 <= 0 表示该窗口不限
    limit_5h?: number;
    limit_1d?: number;
    limit_7d?: number;

    // 新增 —— 到期时间，ISO 8601 字符串；null / 缺失 = 永不过期
    expires_at?: string | null;
};
```

### 2.1 三处校验（全部在 `resolveChannel` 内，请求进入上游之前）

顺序很重要，先便宜后昂贵：

1. **过期检查** — `fetchTokenData` 之后立刻做。
   已过期返回 `401`，消息 `API key has expired`。
2. **模型白名单** — 解析出 `requestedModel` 之后。
   不在白名单返回 `403`，消息 `Model not allowed for this key: <model>`。
   `model_whitelist` 缺失或为空数组时不检查。
3. **窗口限额** — 通过 `TokenUtils.hasRemainingQuota` 之后。
   任一窗口已超限返回 `429`，消息 `Rate limit exceeded: <window> limit reached`。
   **只在 Key 配了至少一个 limit 时才查库**，未配限额的 Key 零额外开销。

窗口聚合用一条 SQL 出三个数：

```sql
SELECT
  COALESCE(SUM(CASE WHEN created_at >= datetime('now','-5 hours') THEN cost_raw ELSE 0 END),0) AS h5,
  COALESCE(SUM(CASE WHEN created_at >= datetime('now','-1 day')   THEN cost_raw ELSE 0 END),0) AS d1,
  COALESCE(SUM(CASE WHEN created_at >= datetime('now','-7 days')  THEN cost_raw ELSE 0 END),0) AS d7
FROM request_log
WHERE api_key = ?
```

> 已知限制：窗口统计依赖 `request_log`。日志保留期默认 90 天，7 日窗口不受影响。
> 若管理员把保留期设到小于 7 天，7 日窗口会少算，属可接受的降级，不额外建计数表。

### 2.2 到期后的清理

不做定时任务。`listMyTokens` 时顺手把已过期的 Key 删掉（惰性清理，与既有日志清理同一思路）。
删除量极小，且只在用户主动看列表时发生。

---

## 3. 新增后端接口（全部挂在 `/api/user`，全部要求登录）

### 3.1 `GET /api/user/dashboard`

一次返回三个维度的用量。全部来自 `request_log`，按会话用户的 `owner_user_id` 过滤。

```jsonc
{
  "success": true,
  "data": {
    "totals": {
      "requestCount": 0,
      "promptTokens": 0,
      "completionTokens": 0,
      "cachedTokens": 0,        // 上游未提供时这些请求不计入，不补 0
      "totalTokens": 0,
      "costRaw": 0,
      "cacheHitRate": null       // cached/prompt，prompt 为 0 时为 null
    },
    "byKey": [
      { "tokenId": 12, "name": "我的笔记本", "maskedKey": "sk-abc123...f00d",
        "requestCount": 0, "promptTokens": 0, "completionTokens": 0,
        "cachedTokens": 0, "costRaw": 0 }
    ],
    "byModel": [
      { "model": "gpt-6.2-sol", "requestCount": 0, "promptTokens": 0,
        "completionTokens": 0, "cachedTokens": 0, "costRaw": 0 }
    ]
  }
}
```

红线：
- 按 Key 聚合用 `request_log.api_key` 与 `api_token.key` 连接，**输出只能是打码后的 key**，
  完整 key 永不出现在响应里。
- 已删除的 Key 在 `request_log` 里仍有记录：`tokenId` 为 `null`，`name` 为 `已删除的 Key`。
- `cached_tokens` 用 `SUM` 时 NULL 不计入（SQLite SUM 自动忽略 NULL），这与「不补 0」一致。

### 3.2 `GET /api/user/models`

模型广场数据。按供应商分类。

```jsonc
{
  "success": true,
  "data": {
    "providers": [
      {
        "provider": "OpenAI",
        "providerType": "openai",
        "channels": [
          {
            "channelKey": "codex pro-kitool",   // 注意：这是渠道标识，不是 api_key
            "channelName": "Codex Pro",
            "modelCount": 7,
            "models": [
              {
                "name": "gpt-6.2-sol",
                "upstreamId": "gpt-6.2-sol",
                "pricing": {
                  "input": 180, "output": 4000,
                  "cacheWrite": 1000, "cacheRead": 80,
                  "billingMode": "volume"
                }
              }
            ]
          }
        ]
      }
    ]
  }
}
```

红线：**绝不返回 `api_key` / `api_keys` / `endpoint`**。只返回展示需要的字段。
只有 `enabled !== false` 的渠道与其启用模型出现在这里。

供应商分类映射（渠道 `type` → 供应商名）：

| channel type | 供应商 |
|---|---|
| `openai`, `azure-openai`, `openai-responses`, `azure-openai-responses`, `openai-audio`, `azure-openai-audio` | OpenAI |
| `claude`, `claude-to-openai` | Anthropic |
| `gemini` | Google |

`codex pro-kitool` 这类渠道，`channelName` 取渠道配置的 `name`，
同时提供一个简短标签（取 key 里最后一个连字符之后的部分，没有则用 name）。

### 3.3 `POST /api/user/redeem`

```jsonc
// 请求
{ "code": "REDEEM-XXXX" }
// 成功
{ "success": true, "data": { "amount": 5000000000, "quotaTotal": 10000000000 } }
```

行为（全部在一个 D1 batch 事务内，避免「码被核销但额度没加上」）：
1. 把 `code` 统一 `trim()`，**大小写敏感**（与图二「兑换码区分大小写」一致）。
2. 查 `redemption_code`：不存在 → 400 `兑换码不存在`。
3. 已过期 → 400 `兑换码已过期`。
4. `used_count >= max_uses` → 400 `兑换码已被用完`。
5. `used_count + 1` → 更新；同时 `users.quota_total = quota_total + amount`。
   `users.quota_total` 为 -1（无限）时**不加**，直接返回成功但不改额度，
   响应里 `quotaTotal: -1`，前端提示「当前账号已是无限额度，兑换码未消耗」——
   注意这条分支**不核销兑换码**（不能白吃用户的码）。
6. 所有 `api_token` 的 `total_quota` 也要同步 +amount，
   否则 Key 的额度还是旧的，用户加了钱仍然 402。
   `total_quota = -1` 的 Key 不动。

> 并发安全：用 `UPDATE redemption_code SET used_count = used_count + 1
> WHERE code = ? AND used_count < max_uses` 的条件更新做原子核销，
> `meta.changes === 0` 即表示被别的请求抢先，返回「已被用完」。

### 3.4 `POST /api/user/password`

```jsonc
{ "currentPassword": "...", "newPassword": "..." }
```
- 校验旧密码（恒定时间比较，复用 `user/crypto.ts` 的 `verifyPassword`）。
- 新密码长度 8~128，与管理员重置密码的规则一致。
- 成功后**删除该用户全部会话**（包括当前会话），前端跳回登录页。
  理由：改密码必须让旧会话失效，这是安全底线，不提供「保留当前会话」选项。

### 3.5 `POST /api/user/token` 扩展

请求体新增：

```jsonc
{
  "name": "...",
  "channel_keys": ["codex pro-kitool"],   // 新的：长度必须恰好为 1
  "model_whitelist": ["gpt-6.2-sol"],     // 可选；空数组 = 不限模型
  "limit_5h": 5000000000,                  // 可选；原始单位
  "limit_1d": 10000000000,
  "limit_7d": 30000000000,
  "expires_at": "2026-12-31T00:00:00.000Z" // 可选；null = 永不过期
}
```

校验：
- `channel_keys` 必须恰好 1 个，且该渠道存在且启用。多传或少传都是 400。
  **例外**：为兼容调用方，不传 `channel_keys` 时退化为「全部已启用渠道」的旧行为，
  但前端永远会传 1 个，所以正常路径永远是单供应商。
- `model_whitelist` 里每个模型必须在该渠道的启用模型里（大小写敏感，与运行时匹配一致）。
- 三个 limit 若给值必须是正整数字符串化后能放下，且 `<= 1e15`（防手滑多打几个零）。
- `expires_at` 必须是合法 ISO 时间且晚于当前时间。

### 3.6 `GET /api/user/token` 扩展

列表项新增：`channelKeys`（供应商 key 列表，**不是 api_key**）、`modelWhitelist`、
`limit5h`、`limit1d`、`limit7d`、`expiresAt`、`expired`（布尔）。

---

## 4. 兑换码表

```sql
CREATE TABLE IF NOT EXISTS redemption_code (
    code TEXT PRIMARY KEY,
    amount INTEGER NOT NULL DEFAULT 0,   -- 原始计费单位
    max_uses INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,                      -- NULL = 永不过期
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT 'system',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_redemption_code_created ON redemption_code (created_at);
```

**必须进 `DB_INIT_QUERIES`**，不能只手工建表——上一个 bug 就是 `request_log` 漏在
初始化 SQL 外面，换库就丢表。

管理员侧接口（`/api/admin/redemption`，GET 列表 / POST 新建 / DELETE 删除）
按现有 `invite_api.ts` 的写法来，同样要过敏感字符串自查。

---

## 5. 前端结构

```
frontend/src/
  components/layout/
    UserLayout.tsx          # 重写：侧边栏 + 顶栏 + 头像菜单
  pages/user/
    UserDashboard.tsx       # D：三维度用量
    UserTokens.tsx          # C：列表（沿用现有文件，改造成列表页）
    UserTokenCreate.tsx     # C：独立创建页
    UserModelSquare.tsx     # E：模型广场
    UserRedeem.tsx          # F：兑换码
    UserAccount.tsx         # B：账号设置
```

路由（全部包在 `UserProtectedRoute` 内）：

| 路径 | 组件 |
|---|---|
| `/user/dashboard` | UserDashboard |
| `/user/tokens` | UserTokens |
| `/user/tokens/new` | UserTokenCreate |
| `/user/models` | UserModelSquare |
| `/user/redeem` | UserRedeem |
| `/user/account` | UserAccount |

重定向：`/user/tokens` 仍是列表；`/user` 落地页跳 `/user/dashboard`。
登录成功后跳 `/user/dashboard`（不是 `/user/tokens`）。

### 5.1 侧边栏

固定顺序，图标用 lucide：

| 顺序 | 标题 | 图标 | 路由 |
|---|---|---|---|
| 1 | 仪表盘 | `LayoutDashboard` | `/user/dashboard` |
| 2 | 我的 Key | `KeyRound` | `/user/tokens` |
| 3 | 模型广场 | `Store` | `/user/models` |
| 4 | 兑换码 | `Ticket` | `/user/redeem` |

底部：账号设置（`Settings`）+ 退出登录。
移动端：默认收起为抽屉，由顶栏左侧按钮唤出。

### 5.2 顶栏

左：折叠按钮 + 当前页面标题。
右：头像圆钮（邮箱首字母，缩写两个字符）。
下拉菜单：邮箱（禁用项，仅展示）、账号设置、退出登录。

### 5.3 仪表盘（D）

三段，竖向排列：

1. **总览卡片** — 6 个指标：
   总花费（元）、请求数、输入 tokens、输出 tokens、缓存命中 tokens、缓存命中率。
   缓存命中率在 `promptTokens === 0` 时显示 `—`，不显示 `0%`。
2. **按 Key** — 表格：名称 / Key（打码）/ 请求数 / 输入 / 输出 / 缓存命中 / 花费。
3. **按模型** — 表格：模型 / 请求数 / 输入 / 输出 / 缓存命中 / 花费。

三个表都支持点击表头排序（前端排序即可，数据量小）。
空态文案：「还没有请求记录，去创建 Key 开始使用」。

### 5.4 模型广场（E）

对齐参考图的信息层次：

- 顶部：供应商分类切换（OpenAI / Anthropic / Google），选中项高亮。
- 中部：该供应商下的渠道卡片（如 Codex Pro），显示渠道名、模型数、
  最低价标签。选中卡片高亮带勾。
- 下部：**下方列出该渠道的全部模型与价格**（这是参考图强调的重点）：
  - 模型名 + 可点击复制的模型 ID
  - 单位说明：`每 1M tokens · CNY 实付价`
  - 四格价格：输入 / 输出 / 缓存写入 / 缓存读取
  - 上游未配置某项时显示 `—`，不显示 `0.00`

价格换算：原始单位 `raw` → 元/百万 token = `raw / 1000`（因为 1 元/M = 1000 原始单位）。

### 5.5 创建 Key（C）

独立页面，分区块：

1. **基础**：Key 名称。
2. **供应商**：单选卡片，显示已启用渠道。选中后展开该渠道的模型。
3. **模型**：多选复选框，默认全选。提供「全选 / 清空」。
   若一个都不选，提示「不选 = 不限制模型」，并允许提交（落库时不写该字段）。
4. **限额**：三个数字输入（5 小时 / 1 日 / 7 日），单位元。
   留空 = 不限。输入 0 也视为不限，并在下方小字说明。
5. **有效期**：单选 —— 永不过期 / 7 天 / 30 天 / 90 天 / 自定义。
   自定义用日期时间选择器，必须晚于当前时间。
6. 提交后展示完整 Key（沿用现有的「只显示一次」对话框语义）。

### 5.6 兑换码（F）

单输入框 + 兑换按钮。成功后就地显示「已加 ¥X，当前总额度 ¥Y」并刷新额度。
失败按后端消息显示（不存在 / 已过期 / 已被用完）。

---

## 6. 验证标准

不满足以下任一条即为未完成：

1. `npx tsc --noEmit` 零错误。
2. `npx vite build` 通过。
3. 后端三处校验有可执行测试，且测试跑的是真实源码（esbuild 打包后运行），
   不是复述逻辑。
4. 兑换码并发核销测试：同一个码两个请求抢，只有一个成功。
5. 敏感串自查命中 0：Cloudflare API token 前缀、管理员 token 前缀、
   API Key 明文（`sk-` 后接 40 位以上 hex）、CF 账号 ID 前缀，四类都不许出现在 diff 里。
6. 线上实测：新建单供应商 Key → 请求一次 → 仪表盘三个维度都有数；
   兑换码兑换后额度真实增加。

---

## 7. 明确不做的事

- 不做并发数限制 / 并发数兑换。
- 不做试用权限。
- 不做缓存写入与读取的用量拆分（上游不给）。
- 不改动管理员侧任何既有页面与接口行为。
- 不引入新 npm 依赖（图表用现有 lucide + 手写条形即可，不装 recharts）。