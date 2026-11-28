# 管理员用户面板 + 请求日志 · 契约

> **唯一事实来源。所有子代理严格按此实现，不得改字段名、函数名、返回结构。**
> 生成时间：2026-11-28
> 前提：阶段一~四已完成，用户体系（users / invite_code / user_session / api_token）已上线。

---

## 0. 用户已拍板的四个决策（不要自行改动）

| 决策 | 用户选择 |
|---|---|
| 密码 | **只允许重置，不允许查看**（原始密码是 PBKDF2 单向哈希，无法还原） |
| 日志清理 | **保留天数可自定义** + **可手动清理** + **日志内容可复制** |
| 统计维度 | **用户维度与 Key 维度都做** |
| 日志内容 | **只记录元数据**，绝不记录请求/响应正文 |

---

## 1. 新增：request_log 表

在 `src/db/index.ts` 的 `DB_INIT_QUERIES` 末尾追加（不改已有表）：

```sql
CREATE TABLE IF NOT EXISTS request_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    api_key TEXT,
    model TEXT,
    channel_key TEXT,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    cached_tokens INTEGER,
    total_tokens INTEGER,
    cost_raw INTEGER DEFAULT 0,
    stream INTEGER DEFAULT 0,
    status INTEGER,
    latency_ms INTEGER,
    upstream_latency_ms INTEGER,
    error_code TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_request_log_user_time ON request_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_request_log_key_time ON request_log(api_key, created_at);
CREATE INDEX IF NOT EXISTS idx_request_log_created ON request_log(created_at);
```

### 1.1 字段语义（严格遵守）

| 字段 | 说明 |
|---|---|
| `user_id` | 取自 key 的 `owner_user_id`，可为 null（系统 key） |
| `api_key` | **明文 key 可存**（仅管理员可见，用于 Key 维度聚合） |
| `prompt_tokens` | 上游 `usage.prompt_tokens`；上游没给则 NULL |
| `completion_tokens` | 上游 `usage.completion_tokens`；没给则 NULL |
| `cached_tokens` | 上游 `usage.prompt_tokens_details.cached_tokens`；**没给则 NULL，绝不写 0** |
| `total_tokens` | 上游 `usage.total_tokens`；没给则 prompt+completion |
| `cost_raw` | 本次花费（原始计费单位，与现有计费一致） |
| `stream` | 1 = 流式，0 = 非流式 |
| `status` | HTTP 状态码 |
| `latency_ms` | 端到端耗时（含中转） |
| `upstream_latency_ms` | 上游耗时；无法区分时写 NULL |
| `error_code` | 失败时的错误码/简述，成功为 NULL |

### 1.2 硬约束

- **绝不记录请求正文、响应正文、系统提示词、用户消息内容**
- `cached_tokens` 上游未提供时必须是 `NULL`，不是 `0`。前端据此区分"命中 0"与"上游不支持"
- 日志写入必须是**尽力而为（best-effort）**：写日志失败绝不能让主请求失败

---

## 2. 写入点

位置：`src/admin/token_utils.ts` 的 `processUsage`（已经在算钱的地方）。

新增独立函数，不要污染原有计费逻辑：

```ts
// src/admin/request_log.ts
export interface RequestLogInput {
    userId: string | null;
    apiKey: string;
    model: string;
    channelKey: string;
    promptTokens: number | null;
    completionTokens: number | null;
    cachedTokens: number | null;   // null = 上游未提供
    totalTokens: number | null;
    costRaw: number;
    stream: boolean;
    status: number;
    latencyMs: number | null;
    upstreamLatencyMs: number | null;
    errorCode: string | null;
}

/** 尽力而为写日志：内部 try/catch 吞掉所有异常，绝不抛出 */
export async function writeRequestLog(c: Context<HonoCustomType>, input: RequestLogInput): Promise<void>
```

调用处若拿不到某些字段，传 `null`，不要传 0。

---

## 3. 管理员接口（全部挂在 `/api/admin/*`，沿用 x-admin-token 鉴权）

### 3.1 GET `/api/admin/users` — 用户列表

Query 参数：`limit`（默认 50，最大 200）、`offset`（默认 0）、`q`（可选，按邮箱/名称模糊搜索）

响应：

```json
{
  "success": true,
  "data": {
    "total": 2,
    "items": [
      {
        "id": "uuid",
        "email": "a@b.com",
        "displayName": "名字",
        "role": "user",
        "status": "active",
        "quotaTotal": 5000000000,
        "quotaUsed": 98880000,
        "quotaRemaining": 4901120000,
        "tokenCount": 1,
        "requestCount": 37,
        "promptTokens": 12000,
        "completionTokens": 8000,
        "cachedTokens": 3000,
        "lastActiveAt": "2026-11-28 12:00:00",
        "createdAt": "2026-11-28 01:32:56"
      }
    ]
  }
}
```

说明：
- `quotaUsed` = 该用户所有 key 的 `usage` 之和
- `requestCount` / token 三项 = 从 `request_log` 聚合
- `cachedTokens` 若该用户全部请求都是 NULL，返回 `null`
- `lastActiveAt` = 该用户最近一条日志时间，无日志则 `null`
- **绝不返回 password_hash**

### 3.2 PATCH `/api/admin/users/:id` — 改额度 / 状态 / 显示名

请求体（字段都可选，只传要改的）：

```json
{
  "quotaTotal": 10000000000,
  "status": "active",
  "displayName": "新名字"
}
```

- `quotaTotal`：整数，`-1` 表示无限；范围 `-1` 或 `>= 0`
- `status`：`"active"` | `"disabled"`
- 返回改后的单个用户对象（同 3.1 的 item 结构）
- 用户不存在返回 404

### 3.3 POST `/api/admin/users/:id/password` — 重置密码

请求体：

```json
{ "password": "至少8位" }
```

- 用现有 `hashPassword` 生成新 hash 覆盖
- **同时删除该用户所有 user_session**（强制所有设备重新登录）
- 长度校验 >= 8
- 返回 `{ "success": true }`

### 3.4 GET `/api/admin/logs` — 请求日志查询

Query 参数（全部可选）：

| 参数 | 说明 |
|---|---|
| `userId` | 按用户过滤 |
| `apiKey` | 按 key 过滤（明文） |
| `model` | 按模型过滤 |
| `status` | 按状态码过滤（如 200） |
| `from` / `to` | 时间范围（`YYYY-MM-DD` 或完整时间） |
| `limit` | 默认 100，最大 500 |
| `offset` | 默认 0 |

响应：

```json
{
  "success": true,
  "data": {
    "total": 120,
    "items": [
      {
        "id": 42,
        "userId": "uuid",
        "userEmail": "a@b.com",
        "apiKey": "sk-abc...",
        "model": "gpt-6.2-sol",
        "channelKey": "codex pro-kitool",
        "promptTokens": 8,
        "completionTokens": 11,
        "cachedTokens": null,
        "totalTokens": 19,
        "costRaw": 98880000,
        "stream": false,
        "status": 200,
        "latencyMs": 3200,
        "upstreamLatencyMs": null,
        "errorCode": null,
        "createdAt": "2026-11-28 12:00:00"
      }
    ]
  }
}
```

`apiKey` 在列表里做打码（前 8 + `...` + 后 4），但 `apiKey` 过滤参数接受完整 key。

### 3.5 GET `/api/admin/logs/stats` — 统计与上游支持率

Query 参数同 3.4（时间范围）。

```json
{
  "success": true,
  "data": {
    "totalRequests": 120,
    "successRequests": 118,
    "failedRequests": 2,
    "promptTokens": 12000,
    "completionTokens": 8000,
    "cachedTokens": 3000,
    "costRaw": 98880000,
    "avgLatencyMs": 3100,
    "cacheHitRate": 0.25,
    "cacheSupport": {
      "supportedRequests": 100,
      "totalRequests": 120,
      "note": "19% 的请求上游未返回 cached_tokens"
    }
  }
}
```

**`cacheHitRate` 规则**：只在 `cached_tokens` 非 NULL 的请求上计算：
`SUM(cached_tokens) / SUM(prompt_tokens)`，分母为 0 或全部 NULL 时返回 `null`。

### 3.6 DELETE `/api/admin/logs` — 手动清理

Query：`before`（必填，`YYYY-MM-DD`，删除该日期之前的日志）
或 `all=true`（清空全部，需二次确认由前端负责）

返回 `{ "success": true, "data": { "deleted": 1234 } }`

### 3.7 自动清理配置

存进已有 `settings` 表（键值表），key 为 `log_retention_days`。

- GET `/api/admin/logs/retention` → `{ "success": true, "data": { "days": 90 } }`
- POST `/api/admin/logs/retention` body `{ "days": 90 }` → 保存；`0` 表示永久保留

**自动清理的实现方式**：Workers 没有内置 cron 的话，采用**惰性清理**——
每次有管理员访问 `/api/admin/logs` 或 `/api/admin/users` 时，以 1% 概率（或距上次清理超 1 小时）执行一次 `DELETE FROM request_log WHERE created_at < date('now', '-N days')`。
在响应里带上 `cleanupRan: boolean` 与 `deletedByCleanup: number` 便于观察。

---

## 4. 用户侧：额度展示补充 token 明细

### 4.1 GET `/api/user/usage` 扩展

在现有返回体上**只增不改**：

```json
{
  "quotaTotal": 5000000000,
  "usedTotal": 98880000,
  "remaining": 4901120000,
  "tokenCount": 1,
  "requestCount": 37,
  "promptTokens": 12000,
  "completionTokens": 8000,
  "cachedTokens": null,
  "cacheHitRate": null
}
```

规则同上：`cachedTokens` 全为 NULL 时返回 `null`，不返回 0。

### 4.2 GET `/api/user/token` 扩展

每个 key 增加：`requestCount`、`promptTokens`、`completionTokens`、`cachedTokens`（可为 null）。

---

## 5. 前端页面

### 5.1 新增 `frontend/src/pages/Users.tsx`（管理员）

- 表格列：邮箱 / 名称 / 额度（元）/ 已用（元）/ 请求数 / Key 数 / 状态 / 最后活跃 / 操作
- 顶部：搜索框、统计卡片（用户总数 / 总请求数 / 总消耗）
- 操作：编辑（改额度、名称、状态）、重置密码
- 路由 `/users`，侧边栏「管理」组，图标 `Users`

### 5.2 新增 `frontend/src/pages/RequestLogs.tsx`（管理员）

- 筛选：用户、模型、状态、时间范围
- 表格列：时间 / 用户 / Key（打码）/ 模型 / 输入 / 输出 / 缓存 / 命中率 / 花费 / 耗时 / 状态
- 缓存列：`null` 显示「上游未提供」（灰色），`0` 显示「0」——**必须区分**
- 统计条：总请求 / 成功率 / 总 token / 缓存命中率 / 上游支持率
- 两个按钮：**复制日志**（导出当前筛选结果为 TSV 到剪贴板）、**清理**（选日期或全部）
- 保留天数设置（输入框 + 保存）
- 路由 `/logs`，侧边栏「工具」组，图标 `ScrollText`

### 5.3 用户侧 `UserTokens.tsx` 增强

额度卡片下方加一行小字：`请求 37 次 · 输入 12,000 / 输出 8,000 token · 缓存命中率 25%`；
缓存为 null 时显示 `缓存：上游未提供`。

---

## 6. 硬约束（违反即返工）

1. **绝不返回或存储明文密码**；只允许 `hashPassword` 覆盖
2. **绝不记录请求/响应正文**
3. `cached_tokens` 上游未提供必须是 `NULL`
4. 写日志必须 try/catch 吞异常，不影响主流程
5. 不改动已有 `users` / `api_token` / `invite_code` / `user_session` 表结构（只加新表）
6. 不改动现有计费逻辑的计算结果
7. 所有管理员接口必须走已有 `x-admin-token` 中间件
8. 代码风格：4 空格缩进、双引号、分号、中文注释
9. **不要 push**，完成后报告改动清单

---

## 7. 验收标准

```bash
npx tsc --noEmit                  # 后端零错误
cd frontend && npx tsc -p tsconfig.app.json --noEmit && npx vite build
```

功能自测（可让主对话代跑）：
1. 发起一次真实请求 → request_log 有记录，token 数对得上
2. 上游未返回 cached_tokens 时 → 库里是 NULL，接口返回 null，前端显示「上游未提供」
3. 改额度 → 用户侧 `/api/user/usage` 立即反映
4. 重置密码 → 旧密码登录失败，新密码成功，旧 session 全部失效
5. 日志筛选/复制/清理正常
6. 保留天数设为 1，造一条 2 天前的日志，触发清理后被删

---

鱼鱼留。