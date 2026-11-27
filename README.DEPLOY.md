# AI 中转站（Cloudflare Workers）

基于 [Tokinx/one-api-workers](https://github.com/Tokinx/one-api-workers)（MIT，源自 [dreamhunter2333/awsl-one-api](https://github.com/dreamhunter2333/awsl-one-api)）的中转站部署仓库。

对外只发自己的 `sk-` 令牌，上游 API Key 全部留在 Worker 的 secret 里，配合配额、限流、用量统计和管理后台。

## 当前部署

| 项 | 值 |
| --- | --- |
| 管理后台 / API 根地址 | https://one-api-workers.ymmhl91.workers.dev |
| Worker 名称 | `one-api-workers` |
| D1 数据库 | `one-api-workers` |
| 自动部署 | 推 `main` 触发 `.github/workflows/deploy.yml` |

客户端接法：

```bash
export OPENAI_BASE_URL="https://one-api-workers.ymmhl91.workers.dev/v1"
export OPENAI_API_KEY="sk-<后台生成的令牌>"
```

Claude Code 等走 Anthropic 协议的客户端，base URL 填 `https://one-api-workers.ymmhl91.workers.dev`，会自动走 `/v1/messages`。

## 能力

| 能力 | 说明 |
| --- | --- |
| 统一入口 | `/v1/chat/completions`、`/v1/messages`、`/v1/responses`、`/v1/audio/speech`、`/v1/models` |
| 多渠道 | OpenAI、Azure OpenAI、Claude、Gemini、OpenAI Responses |
| 负载均衡 | 单渠道多 Key、失败重试、Key 轮换、跨渠道兜底 |
| 配额计费 | Token 级配额、全局模型定价、渠道级模型定价 |
| 观测 | 写入 Cloudflare Analytics Engine，后台看总量/趋势/分布/日志检索 |
| 管理后台 | React + Vite，渠道、令牌、定价、API 测试、系统设置 |
| 安全 | 管理员令牌登录、可选 Telegram 2FA、登录路径限流与会话 Cookie |

## 部署前准备

需要一个 Cloudflare 账号，以及一个 API Token（在 [My Profile → API Tokens](https://dash.cloudflare.com/profile/api-tokens) 创建）。

Token 需要这些权限：

- **Account** → `Workers Scripts: Edit`
- **Account** → `D1: Edit`
- **Account** → `Account Analytics: Read`
- **Account** → `Workers Analytics Engine: Edit`
- **Zone**（绑定自定义域名时才需要）→ `Workers Routes: Edit`

同时记下 **Account ID**（控制台右侧栏，或 Workers 页面 URL 里的那串 32 位十六进制）。

## GitHub 配置

在仓库 **Settings → Secrets and variables → Actions** 里添加：

| Secret | 必填 | 说明 |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | ✅ | 上面创建的 API Token |
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare Account ID |
| `ADMIN_TOKEN` | ✅ | 管理后台登录密码，自己定一个足够长的随机串 |
| `CF_API_TOKEN` | 建议 | 用于查询 Analytics Engine 的只读 Token（可只给 `Account Analytics: Read` + `Workers Analytics Engine: Read`） |
| `CF_ACCOUNT_ID` | 建议 | 与 `CLOUDFLARE_ACCOUNT_ID` 相同 |
| `D1_DATABASE_ID` | 可选 | 留空时 CI 会自动查找或创建名为 `one-api-workers` 的 D1 数据库 |

`ADMIN_TOKEN` 生成建议：

```bash
openssl rand -hex 32
```

## 部署

推到 `main` 即自动部署；也可以在 **Actions → Deploy to Cloudflare Workers → Run workflow** 手动触发。

流水线做的事：

1. 装依赖、Worker 类型检查、构建管理后台到 `public/`
2. 调 `scripts/ci-prepare.mjs`：查/建 D1 数据库，把 `database_id` 写进 `wrangler.jsonc`
3. **先**推送运行时 secret（`ADMIN_TOKEN` / `CF_API_TOKEN` / `CF_ACCOUNT_ID`）
4. 再 `wrangler deploy`

第 3 步必须在第 4 步之前：`wrangler.jsonc` 里的 `secrets.required` 会在 deploy 时校验，缺任何一个都会拒绝发布。

数据库表结构由 Worker 首次请求时自动创建，不需要手动跑迁移。

## 部署后

1. 打开 `https://<worker 域名>/`，用 `ADMIN_TOKEN` 登录
2. **渠道管理** 里新增渠道：选类型（OpenAI / Claude / Gemini / Azure…）、填上游 Base URL 和 API Key、勾选支持的模型
3. **令牌管理** 里新建令牌：设置额度、过期时间、可用模型、可用渠道
4. 客户端配置：

```bash
export OPENAI_BASE_URL="https://<worker 域名>/v1"
export OPENAI_API_KEY="sk-<后台生成的令牌>"
```

## Analytics Engine（可选）

用量细粒度观测依赖 Cloudflare Analytics Engine，而它**没有开通 API**，必须人工点一次：

1. 打开 https://dash.cloudflare.com/?to=/:account/workers/analytics-engine
2. 按页面提示启用（免费额度足够个人用）
3. 回到本仓库，把 `wrangler.jsonc` 末尾这段取消注释，然后推一次：

```jsonc
"analytics_engine_datasets": [
  { "binding": "USAGE_ANALYTICS", "dataset": "usage_events_by_token" }
]
```

未开通时 Worker 照常工作，代码里 `getAnalyticsBinding()` 会返回 `null` 并跳过写入；只是后台的用量图表没有数据。

## 本地开发

```bash
npm install
cp .dev.vars.example .dev.vars   # 填 ADMIN_TOKEN / CF_API_TOKEN / CF_ACCOUNT_ID
npx wrangler dev --config wrangler.local.jsonc --local
```

前端联调：

```bash
cd frontend && npx vite
```

## 绑定自定义域名

在 `wrangler.jsonc` 里加：

```jsonc
"routes": [
  { "pattern": "api.example.com", "custom_domain": true }
]
```

域名必须已经托管在同一个 Cloudflare 账号下。

## 安全提醒

- 不要把上游 API Key 写进 `wrangler.jsonc` 或提交到仓库，一律用 secret。
- `ADMIN_TOKEN` 泄露等于后台全开，建议开启 Telegram 2FA（系统设置里）。
- 对外开放前先设好每个令牌的额度上限，避免被刷爆。

## 许可

MIT。上游版权见 `LICENSE`。