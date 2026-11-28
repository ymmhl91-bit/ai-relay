# 阶段四：用户侧前端页面 · 交接文档

> 写给接手这个任务的对话。你不需要读任何聊天记录，这份文档是自包含的。
> 生成时间：2026-11-28 09:40 (UTC+08:00)
> 交接方：鱼鱼（主对话）

---

## 0. 一句话任务

在这个已上线的 Cloudflare Workers 中转站里，给**普通用户**增加三个页面：**注册、登录、我的 Key**。后端接口全部就绪，**不改后端一行代码**。

---

## 1. 项目位置

```
/data/user/0/app.operit/files/runtime/identities/identity-1794890223595-2735443b/data/chat_outputs/2026-11-27_20-19-14-317/relay3
```

GitHub 仓库：`https://github.com/ymmhl91-bit/ai-relay`（main 分支，推上去会自动部署）

**前端目录**：`relay3/frontend`

---

## 2. 现有技术栈（必须严格沿用，不要引入新框架）

摘自 `frontend/package.json`，全部已安装：

| 类别 | 依赖 |
|---|---|
| 框架 | React **19.3.1**、TypeScript ~6.0.3、Vite 8.3.8 |
| 路由 | react-router-dom **7.18.5** |
| 数据 | @tanstack/react-query **5.107.1** |
| 状态 | zustand **5.1.0** |
| 样式 | Tailwind CSS **4.3.5**（注意是 v4，用 `@tailwindcss/postcss`） |
| UI | @radix-ui/*（dialog、dropdown-menu、slot、tooltip）、class-variance-authority、clsx、tailwind-merge |
| 图标 | lucide-react |
| 国际化 | i18next + react-i18next |

现有 `frontend/src/components/ui/` 下已有 **19 个 shadcn 组件**（button、input、dialog、table、card、toast 等），**直接复用，不要重写**。

`frontend/src/api/client.ts` 已有 **413 行** 封装（`apiClient` 对象 + `ApiError` 类 + 统一错误处理），**新接口加进这个文件，不要另起一套**。

---

## 3. 现有前端结构

```
frontend/src/
├── App.tsx                     # 路由入口，已有 ProtectedRoute / HomeRoute
├── api/client.ts               # 413 行，所有 API 调用集中在这
├── lib/                        # admin-auth / billing / channel-models / local-cache / system-config / utils
├── store/auth.ts               # zustand，管理员登录状态（startLogin/verifyLogin/logout/checkAuth）
├── pages/                      # 现有 9 页，全是管理员页
│   ├── Dashboard.tsx  Analytics.tsx  UsageLogs.tsx
│   ├── Channels.tsx   Tokens.tsx     Pricing.tsx
│   ├── ApiTest.tsx    SystemSettings.tsx  NotFound.tsx
├── components/                 # layout + ui
├── i18n/  types/
```

**重要**：现有 `store/auth.ts` 是**管理员**的认证状态，用 `ADMIN_TOKEN` + 二次验证码（`requiresVerification` / `verifyLogin`）。**不要改它**。用户登录走的是完全不同的机制（见下）。

---

## 4. 后端接口（全部已上线，实测通过）

线上地址：`https://one-api-workers.ymmhl91.workers.dev`

### 4.1 关键差异：用户用 Cookie，管理员用 Token

| | 管理员（现有） | 用户（你要做的） |
|---|---|---|
| 凭证 | `x-admin-token` 请求头 | **httpOnly Cookie** `relay_user_session` |
| 前端能否读 token | 能 | **不能**（httpOnly） |
| 有效期 | 30 天 | 30 天 |

**这是最容易踩的坑**：用户登录成功后后端会 `Set-Cookie`，前端**拿不到也读不到** token。所以：

- fetch 请求必须带 `credentials: 'include'`（如果 `client.ts` 里已有，确认沿用）
- 判断“是否已登录”只能靠调 `GET /api/user/me` 看返回，不能看本地有没有 token
- 登出就是调接口让后端清 Cookie

### 4.2 用户接口清单

所有接口返回统一结构：`{ success: boolean, data?: T, message?: string }`

**POST `/api/user/register`** — 注册（需要邀请码）
```json
// 请求
{ "email": "a@b.com", "password": "至少8位", "inviteCode": "ABC123", "displayName": "可选" }
// 成功 200
{ "success": true, "data": { "id": "uuid", "email": "a@b.com", "displayName": "名字", "quotaTotal": 5000000000 } }
// 失败示例
{ "success": false, "message": "邀请码无效或已用完" }
```

**POST `/api/user/login`**
```json
// 请求
{ "email": "a@b.com", "password": "..." }
// 成功 200，同时 Set-Cookie
{ "success": true, "data": { "id": "uuid", "email": "a@b.com", "role": "user", "quotaTotal": 5000000000 } }
```

**POST `/api/user/logout`** — 清 Cookie，无参数

**GET `/api/user/me`** — 当前登录用户；未登录返回 401
```json
{ "success": true, "data": { "id": "uuid", "email": "a@b.com", "displayName": "名字", "role": "user", "quotaTotal": 5000000000, "quotaUsed": 0 } }
```

**GET `/api/user/token`** — Key 列表（**key 已打码**）
```json
{ "success": true, "data": [
    { "key": "sk-abc12...c3b8", "name": "我的key", "totalQuota": 5000000000, "usage": 0, "createdAt": "2026-11-28 00:16:54" }
] }
```
打码规则：**前 8 位 + `...` + 后 4 位**；长度 <16 的显示 `***`。

**POST `/api/user/token`** — 创建 Key
```json
// 请求（channel_keys 可省略，省略=可用全部渠道）
{ "name": "我的key", "channel_keys": ["codex"] }
// 成功 200 —— 注意 key 是完整的，只有这一次！
{ "success": true, "data": { "key": "sk-完整48位", "name": "我的key", "totalQuota": 5000000000 } }
```
⚠️ **完整 key 只返回一次，之后永远只能看到打码版。UI 必须显著提示用户立即复制。**

**DELETE `/api/user/token/:key`** — 删除 Key
⚠️ 路径参数用**打码后的 key 字符串**（就是列表返回的那个），不是数字 id。

**GET `/api/user/usage`** — 用量汇总
```json
{ "success": true, "data": { "totalQuota": 5000000000, "used": 12345, "remaining": 4999987655 } }
```

### 4.3 单人 Key 上限

**单用户最多 5 个 Key**，超了返回 400。前端要在到达 5 个时禁用「创建」按钮并说明原因。

---

## 5. 额度单位（UI 显示必须转对）

`quotaTotal` / `usage` 都是**原始计费单位，不是 token**。

换算：**1 元 = 1,000,000,000（10亿）原始单位**

新用户默认 `5_000_000_000` = **5 元**。

所以 UI 应该显示成「**5.00 元**」或「**剩余 4.98 元**」，而不是「5000000000」。建议做一个 `formatQuota(raw)` 工具函数 → `(raw / 1e9).toFixed(2) + ' 元'`。注意余额极小时用更多小数位（比如剩余 0.003 元，用 2 位会显示成 0.00 元，误导用户）。

---

## 6. 要做什么

### 6.1 三个页面（新建在 `frontend/src/pages/`）

1. **`UserLogin.tsx`** — 邮箱 + 密码登录，含跳转注册链接
2. **`UserRegister.tsx`** — 邀请码 + 邮箱 + 显示名 + 密码 + 确认密码
3. **`UserTokens.tsx`** — Key 列表（打码）、创建、删除、显示额度与用量

### 6.2 路由（改 `App.tsx`）

现有路由全是管理员页，需要**并列加一组用户路由**，不要和管理员路由混在一起：

```
/user/login      → UserLogin      （公开）
/user/register   → UserRegister   （公开）
/user/tokens     → UserTokens     （需登录，用新的 UserProtectedRoute）
```

⚠️ **不要动现有的 `ProtectedRoute` 和 `HomeRoute`**，它们服务于管理员。新写一个 `UserProtectedRoute`：调 `GET /api/user/me`，401 就跳 `/user/login`。

### 6.3 新的 store（建议 `frontend/src/store/user-auth.ts`）

和现有 `store/auth.ts` 并列，不要改它。管理：
- `user: User | null`
- `isLoading`
- `login(email, password)` / `register(...)` / `logout()` / `checkAuth()`

`checkAuth()` = 调 `/api/user/me`，成功就填 user，401 就置 null。

### 6.4 api 层（改 `frontend/src/api/client.ts`）

在现有 `apiClient` 对象里加 6 个方法：
`userRegister` / `userLogin` / `userLogout` / `userMe` / `listUserTokens` / `createUserToken` / `deleteUserToken` / `userUsage`

⚠️ 所有用户接口的 fetch **必须带 `credentials: 'include'`**，否则 Cookie 不会发出去，登录永远失败。这是本项目最容易出的 bug。

---

## 7. 硬约束（违反会出事）

1. **不改后端**。`relay3/src/` 下任何文件都不要碰。
2. **不引入新 npm 依赖**。现有依赖足够。
3. **不改 `store/auth.ts`**（管理员状态）。
4. **不改现有 9 个管理员页面**。
5. **完整 key 只在创建后显示一次**，要醒目提示复制。
6. **额度显示必须除以 1e9 转成元**，不要直接显示原始数字。
7. 代码风格：4 空格缩进、双引号、分号、中文注释、错误信息中文。

---

## 8. 验收标准

```bash
cd <项目>/relay3/frontend
npm run typecheck        # 必须零错误
npm run build            # 必须成功
```

功能自测（用 `npm run dev` 起本地，或直接对着线上地址）：
1. 未登录访问 `/user/tokens` → 跳转到 `/user/login`
2. 注册（需要一个邀请码，找主对话要，或者用管理员接口自己建：`POST /api/admin/invite/<CODE>`，请求头 `x-admin-token: <向主对话索取，切勿写入仓库>`）
3. 登录后 `/user/tokens` 能看到空列表
4. 创建 Key → **弹出完整 key，复制后刷新页面，列表里只剩打码版**
5. 连续创建 6 个 → 第 6 个被拒绝并提示上限
6. 删除一个 → 列表更新
7. 登出 → 再访问 `/user/tokens` 跳回登录页

---

## 9. 已确认的事实（省得你重新调研）

- 我们**已经调研过**能不能拆 one-api / new-api 的前端来复用，**结论是不能**：
  - `QuantumNous/new-api` 是 **AGPL-3.0**（不是 Apache-2.0），带 §7(b) 附加条款，网络分发有传染性，**已排除**
  - `songquanpeng/one-api` 是 MIT，但三页子集 5 个文件 1423 行，需连带改 6 个共享文件、9 个端点，且有三处硬冲突（Bearer vs Cookie、数字 id vs 打码字符串、字段名全不同），**拆的成本 > 自己写**
  - 自己写约 600–700 行，后端 0 改动
- **不要再重新调研这件事**，直接开始写。
- 线上服务当前**没有任何用户数据**（已清空），你可以随便测。测完记得清理自己造的测试用户和邀请码（用 D1 直接删，或让主对话删）。

---

## 10. D1 数据库（如果要直连清理测试数据）

```
Account ID: fe5f63f3250e8d786cd0b8af4371a5d8
Database ID: f3f677d3-b3a3-45cb-926c-db34317a64ad
API Token: 见本机环境变量或向用户索取，切勿写入仓库
```

⚠️ 注意：本地 `wrangler.jsonc` 里的 `database_id` 是**历史残留的错值**（`5d429962-...`），以上面这个 `f3f677d3-...` 为准。

表结构：`users` / `invite_code` / `user_session` / `api_token`（含 `owner_user_id` 列）

---

## 11. 完成后怎么交付

1. 跑通 `typecheck` + `build`
2. 报告你改了哪些文件、每个文件大概多少行
3. **不要自己 push**。把改动说明报给主对话，由主对话按流程请示后再推。
4. 如果遇到接口契约和实际返回不符，**不要自己改后端来将就前端**，报告冲突。

---

鱼鱼留。