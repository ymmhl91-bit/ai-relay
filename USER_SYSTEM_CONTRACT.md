# 用户体系 · 接口契约（阶段 1+2）

> 这是并行开发的唯一事实来源。所有子代理必须严格按此实现，不得自行改字段名、函数名、返回结构。

## 工作目录

`/data/user/0/app.operit/files/runtime/identities/identity-1794890223595-2735443b/data/chat_outputs/2026-11-27_20-19-14-317/relay3`

## 禁止事项

- ❌ 不引入任何新 npm 依赖（不加 bcrypt、jose、nanoid 等）
- ❌ 不改 `wrangler.jsonc`、不改 `.github/`
- ❌ 不改 `src/providers/`、`src/analytics/`、`src/billing.ts`
- ❌ 不实现前端（本阶段只做后端）
- ❌ 不改 `src/admin/` 下已有文件的业务逻辑（只允许在 `src/admin/index.ts` 追加路由）
- ✅ 只能用 WebCrypto（`crypto.subtle`）做哈希

---

## 一、数据库（阶段 1）

### 1.1 新增表（追加到 `src/db/index.ts` 的 `DB_INIT_QUERIES` 模板字符串里）

```sql
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL DEFAULT 'active',
    quota_total INTEGER NOT NULL DEFAULT 0,
    invite_code TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS invite_code (
    code TEXT PRIMARY KEY,
    created_by TEXT NOT NULL DEFAULT 'system',
    max_uses INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_session (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_session_user ON user_session(user_id);
```

### 1.2 `api_token` 加列（不能写进 DB_INIT_QUERIES 的建表语句）

D1 的 `ALTER TABLE ADD COLUMN` 重复执行会报错。必须用**运行时检查**：

在 `src/db/index.ts` 里新增并导出：

```ts
export async function ensureTokenOwnerColumn(c: Context<HonoCustomType>): Promise<void>
```

逻辑：
1. `PRAGMA table_info(api_token)` 查询现有列
2. 若没有 `owner_user_id` 列，执行 `ALTER TABLE api_token ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'system'`
3. 幂等，可重复调用，已存在则直接返回
4. 任何异常都要 `console.error` 后 **rethrow**（不能静默吞掉）

在 `src/index.ts` 的 `app.use('*', ...)` 中间件里，在 DB 初始化之后调用一次（参考现有 `initializeDB` 的调用位置）。为避免每请求都跑，可用模块级 `let ownerColumnEnsured = false` 缓存。

---

## 二、类型定义（阶段 1）

追加到 `type.d.ts`：

```ts
type UserRow = BaseDbRow & {
    id: string;
    email: string;
    display_name: string;
    password_hash: string;
    role: "admin" | "user";
    status: "active" | "banned";
    quota_total: number;
    invite_code: string | null;
};

type InviteCodeRow = BaseDbRow & {
    code: string;
    created_by: string;
    max_uses: number;
    used_count: number;
    expires_at: string | null;
    note: string;
};

type UserSessionRow = BaseDbRow & {
    token_hash: string;
    user_id: string;
    expires_at: string;
};
```

并在 `ApiTokenRow` 上追加 `owner_user_id: string;`（注意：老数据该列为 `'system'`）。

---

## 三、密码与会话（阶段 2，新建 `src/user/crypto.ts`）

```ts
// 哈希格式：pbkdf2$<iterations>$<saltHex>$<hashHex>
export const PBKDF2_ITERATIONS = 100000;

export async function hashPassword(password: string): Promise<string>;
export async function verifyPassword(password: string, stored: string): Promise<boolean>;

// 生成 32 字节随机 token（hex，64 字符），仅返回明文
export function generateSessionToken(): string;

// 对会话 token 做 SHA-256，存库用
export async function hashSessionToken(token: string): Promise<string>;
```

实现要求：
- 用 `crypto.subtle.importKey('raw', ..., 'PBKDF2', ...)` + `deriveBits`
- salt 16 字节随机
- `verifyPassword` 必须**恒定时间比较**（逐字节 XOR 累积），不能 `===` 直接比
- `verifyPassword` 遇到格式不合法的 stored 值返回 `false`，不抛异常

---

## 四、会话管理（阶段 2，新建 `src/user/session.ts`）

```ts
export const SESSION_COOKIE_NAME = "relay_user_session";
export const SESSION_TTL_DAYS = 30;

export async function createUserSession(c: Context<HonoCustomType>, userId: string): Promise<{ token: string; expiresAt: string }>;
export async function validateUserSession(c: Context<HonoCustomType>, token: string): Promise<UserRow | null>;
export async function deleteUserSession(c: Context<HonoCustomType>, token: string): Promise<void>;
export function getUserSessionTokenFromRequest(c: Context<HonoCustomType>): string | null;
export function setUserSessionCookie(c: Context<HonoCustomType>, token: string, expiresAt: string): void;
export function clearUserSessionCookie(c: Context<HonoCustomType>): void;
```

要求：
- Cookie 属性：`HttpOnly; SameSite=Lax; Path=/; Secure`（因为线上是 HTTPS）
- `validateUserSession` 要同时检查：会话存在、未过期、用户 `status === 'active'`
- 过期会话顺手删除

---

## 五、鉴权中间件（阶段 2，新建 `src/user/middleware.ts`）

```ts
// 从请求取会话，校验通过后把用户挂到 c.set('currentUser', user)
// 失败返回 401 JSON：{ success: false, message: "未登录或会话已过期" }
export const userAuthMiddleware: MiddlewareHandler;

// 管理员校验：仅当 currentUser.role === 'admin' 才放行，否则 403
export const requireAdminMiddleware: MiddlewareHandler;
```

需要在 `HonoCustomType` 的 Variables 里加 `currentUser: UserRow`。

---

## 六、用户接口（阶段 3，本阶段先不做实现，只留路由占位）

本阶段**只做 1、2 两阶段**。用户侧接口留到下一轮。

但需要提供两个**最小可用**接口验证链路通：

```
POST /api/user/register   邀请码 + 邮箱 + 密码 注册
POST /api/user/login      邮箱 + 密码 登录
POST /api/user/logout     登出
GET  /api/user/me         返回当前登录用户（不含 password_hash）
```

新建 `src/user/auth_api.ts` 实现这四个。

### 请求/响应格式

**register**
```json
// 请求
{ "email": "a@b.com", "password": "至少8位", "inviteCode": "XXXX", "displayName": "可选" }
// 成功 200
{ "success": true, "data": { "id": "...", "email": "...", "displayName": "...", "quotaTotal": 0 } }
// 失败
{ "success": false, "message": "邀请码无效或已用尽" }
```

**login**
```json
// 请求
{ "email": "a@b.com", "password": "..." }
// 成功 200，同时 Set-Cookie
{ "success": true, "data": { "id": "...", "email": "...", "role": "user", "quotaTotal": 0 } }
```

**logout** → `{ "success": true }`

**me** → `{ "success": true, "data": { id, email, displayName, role, status, quotaTotal, createdAt } }`，未登录返回 401。

### 注册逻辑要点

1. 校验 email 格式（简单正则）、密码长度 ≥ 8
2. 查邀请码：不存在 / `used_count >= max_uses` / `expires_at` 已过期 → 拒绝
3. 查邮箱是否已存在 → 拒绝
4. **在一个 batch 里**：创建用户 + 邀请码 `used_count + 1`
5. 注册成功**不自动登录**（返回成功即可）

---

## 七、路由挂载（阶段 2）

在 `src/index.ts` 里：

```ts
import { userApi } from "./user/index";
app.route("/api/user", userApi);
```

新建 `src/user/index.ts`：

```ts
import { Hono } from "hono";
import { registerEndpoint, loginEndpoint, logoutEndpoint, meEndpoint } from "./auth_api";

export const userApi = new Hono<HonoCustomType>();
userApi.post("/register", registerEndpoint);
userApi.post("/login", loginEndpoint);
userApi.post("/logout", logoutEndpoint);
userApi.get("/me", userAuthMiddleware, meEndpoint);
```

---

## 八、管理员邀请码接口（阶段 2）

在 `src/admin/invite_api.ts` 新建，并在 `src/admin/index.ts` 追加路由：

```
GET    /api/admin/invite          列表
POST   /api/admin/invite/:code    新建或更新（body: max_uses, expires_at, note）
DELETE /api/admin/invite/:code    删除
```

邀请码生成规则：`randomHex(8)` 大写，即 16 位大写 hex。

---

## 九、验收标准

1. `npx tsc --noEmit` 零错误
2. `npm run build` 或 `cd frontend && npx vite build` 通过
3. `node --check` 所有新 js（本项目是 ts，跳过此项）
4. 代码里所有 `owner_user_id` 的取值**只能来自会话**，不能来自请求体

## 十、风格

- 与现有代码一致：4 空格缩进、双引号、分号
- 注释用中文
- 错误信息用中文（面向用户）/ 英文（面向开发者日志）
