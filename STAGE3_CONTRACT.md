# 阶段 3 · 用户侧 Key 管理接口契约

> 唯一事实来源。子代理必须严格按此实现。

## 背景

阶段 1（数据层）、阶段 2（鉴权层）已完成并部署。现在实现**用户管理自己 API Key** 的接口。

## 工作目录

`/data/user/0/app.operit/files/runtime/identities/identity-1794890223595-2735443b/data/chat_outputs/2026-11-27_20-19-14-317/relay3`

装依赖：`ln -sfn ../relay/node_modules node_modules`（用完删掉，别提交）

## 已有可复用的东西（不要重写）

```ts
// src/user/middleware.ts
export const userAuthMiddleware;   // 校验通过后 c.get('currentUser') 是 UserRow
export const requireAdminMiddleware;

// src/user/session.ts
export const SESSION_COOKIE_NAME;

// src/admin/token_utils.ts  ← 先读这个，里面可能已有 token 生成/解析逻辑
// src/db/index.ts 的 dbOperations
```

## 现有数据结构（务必遵守）

```ts
type ApiTokenRow = BaseDbRow & {
    key: string;              // 主键，就是 token 本身（sk-xxx）
    value: string;            // JSON 字符串，解析后是 ApiTokenData
    usage: number;            // 已用（原始计费单位）
    owner_user_id: string;    // 归属用户 ID，老数据为 'system'
};

type ApiTokenData = {
    name: string;
    channel_keys: string[];   // 可用渠道
    total_quota: number;      // -1 = 无限，0 = 不能用
};
```

## 一、新建 `src/user/token_api.ts`

四个 handler，全部与 `token_utils.ts` 现有风格保持一致（读它，照抄风格）。

### 1.1 `GET /api/user/token` — 列出自己的 key

```ts
export const listMyTokens;
```

- SQL：`SELECT * FROM api_token WHERE owner_user_id = ?` 绑定 `currentUser.id`
- **绝不允许**返回 `channel_keys`
- 返回结构：
```json
{
  "success": true,
  "data": [
    { "key": "sk-xxx", "name": "我的key", "usage": 12345, "totalQuota": 1000000000, "createdAt": "..." }
  ]
}
```
- `key` 要**打码**：只显示前 8 位 + `...` + 后 4 位。完整 key 只在创建时返回一次。
  - 若长度不足 16，全部显示为 `***`

### 1.2 `POST /api/user/token` — 创建自己的 key

```ts
export const createMyToken;
```

请求体：
```json
{ "name": "我的key", "channelKeys": ["codex pro-kitool"] }
```

- `name` 必填，长度 1-32
- `channelKeys` 可选，数组；**必须校验每个 key 都真实存在于 `channel_config` 表**，不存在的拒绝（400）
- 若不给 `channelKeys`，默认取所有已启用的渠道（读 `channel_config` 里 `enabled: true` 的）
- `total_quota` 取 **`currentUser.quota_total`**（不是请求体！）
- `owner_user_id` 取 **`currentUser.id`**（不是请求体！）
- key 生成规则：读 `src/admin/token_utils.ts` 里现有的生成逻辑，**直接复用**；如果那里没有导出可复用的函数，就实现 `sk-` + 48 位随机 hex（用 WebCrypto）
- 单用户最多 5 个 key，超出返回 400「每个用户最多创建 5 个 API Key」
- 成功返回**完整 key**（这是唯一一次能看到完整 key 的机会）：
```json
{ "success": true, "data": { "key": "sk-完整值", "name": "...", "totalQuota": 1000000000 } }
```

### 1.3 `DELETE /api/user/token/:key` — 删除自己的 key

```ts
export const deleteMyToken;
```

- **必须先查归属再删**：`SELECT owner_user_id FROM api_token WHERE key = ?`
- 不存在 → 404
- `owner_user_id !== currentUser.id` → **403**（不要泄露「这个 key 存在但不属于你」，用 404 也行，二选一但要统一）
- 删成功 → `{ "success": true }`

### 1.4 `GET /api/user/usage` — 我的用量汇总

```ts
export const myUsage;
```

```json
{
  "success": true,
  "data": {
    "quotaTotal": 1000000000,
    "usedTotal": 12345,
    "remaining": 999987655,
    "tokenCount": 2
  }
}
```

- `usedTotal` = 该用户所有 key 的 `usage` 之和
- `remaining`：若 `quotaTotal === -1` 返回 -1（无限），否则 `max(0, quotaTotal - usedTotal)`

## 二、路由挂载

修改 `src/user/index.ts`，在现有路由后追加：

```ts
import { listMyTokens, createMyToken, deleteMyToken, myUsage } from "./token_api";

userApi.get("/token", userAuthMiddleware, listMyTokens);
userApi.post("/token", userAuthMiddleware, createMyToken);
userApi.delete("/token/:key", userAuthMiddleware, deleteMyToken);
userApi.get("/usage", userAuthMiddleware, myUsage);
```

注意现有 `userApi.get("/me", userAuthMiddleware, meEndpoint)` 的写法，照它的风格。

## 三、安全红线（违反即不合格）

1. **`owner_user_id` 只能来自 `currentUser.id`**，任何情况下不接受请求体/URL 参数里的归属
2. **`channel_keys` 绝不能出现在任何响应里** —— 用户拿到渠道 key 就能绕过计费
3. **`token` 的列表接口必须带 `WHERE owner_user_id = ?`**，不能查全表再在内存里过滤
4. **删除前必须校验归属**
5. 完整 key 只在 create 的响应里出现一次，list 里必须打码

## 四、验收

1. `node node_modules/typescript/bin/tsc --noEmit` 零错误
2. 三条安全红线逐条自检并在汇报里写明「第 N 条：已满足，证据是 X」

## 五、风格

- 4 空格缩进、双引号、分号
- 中文注释
- 错误信息中文
- 不引入任何 npm 依赖
