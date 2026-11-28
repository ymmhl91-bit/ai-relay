# 用户侧 v3 改造契约：邀请返利 + 公告栏

> 状态：实施中。本文件与任何实现冲突时以本文件为准；要改先改本文件。
> 前序：USER_SYSTEM_CONTRACT.md、ADMIN_PANEL_CONTRACT.md、USER_FRONTEND_V2_CONTRACT.md

---

## 0. 本轮需求原文拆解

### 第 1 条
- 新用户额度改为 0
- 用**管理员**的邀请码注册，赠送额度由该邀请码自定义
- 普通用户也能建邀请码，**同一时间只有一个**
- 有人通过用户的邀请码注册：新用户得 5 元，邀请者得 1.5 元
- 两个金额是全局变量，管理员可改，并且要把规则提示给用户

### 第 2 条
- 公告栏，展示管理员发布的公告
- 管理员可新建 / 编辑 / 删除
- 新公告可设置「发布时强制弹窗」
- 弹窗点「已读」后不再弹
- 多条弹窗堆叠，需逐条已读

---

## 1. 必须先说清楚的三个问题（用户可据此否决或改需求）

### 1.1 【严重】邀请返利存在刷额度闭环，无法靠「同一时间只有一个」挡住

「同一时间只有一个邀请码」**不构成任何限制**。删除是免费的、即时的，
所以用户完全可以：建码 → 用小号注册 → 拿 5 元 → 删码 → 再建码 → 再刷。

单次收益：注册者 +5 元，邀请者 +1.5 元。**每刷一次，系统净支出 6.5 元额度。**

而且额度是真钱（兑换码按元换算、上游按量计费），这不是「薅点 token」，是直接印钱。

因此本轮实现**必须**至少满足下面三条之一，否则实现出来就是个提款机：

| 方案 | 做法 | 代价 |
|---|---|---|
| A（默认采纳） | 邀请码**不可删除**，只能改配置；每个用户一生只发一个，作废也不回收名额 | 用户无法重发，只能改 |
| B | 允许重新生成，但**冷却 30 天**，且新码沿用旧码已用的奖励计数 | 实现复杂，仍有边角 |
| C | 直接砍掉「用户建邀请码」，只保留管理员发码 + 自定义赠送 | 与需求不符 |

**默认按 A 实现**，并把「不可删除」写进用户界面文案，让用户知道这不是缺陷。

### 1.2 邀请奖励的发放对象只能是「被邀请来的人」

需求写「新用户得 5 元，邀请者得 1.5 元」，但这里有两个必须钉死的细节：

- **新用户的 5 元**：只有走**普通用户**邀请码注册才发。
  走管理员邀请码时，赠送额度以邀请码上的 `signup_bonus` 为准（可配 0），不发这 5 元。
  否则管理员码 = 白送 5 元，与「赠送额度可自定义」自相矛盾。
- **邀请者的 1.5 元**：只有在邀请者账号 `status === 'active'` 时才发。
  被停用的账号不再获得返利，防止「先刷一批再被封」。
- 邀请者不能是自己（自邀请）：注册时若邀请码 owner 的邮箱与新用户邮箱相同，拒绝注册。

### 1.3 「同一时间只有一个」用数据库唯一约束保证，不靠代码判断

用 `invite_code.owner_user_id` + 唯一索引实现。靠「先查有没有再插入」在并发下会漏。

```sql
-- 只对普通用户码生效；管理员码 owner 为 NULL，不受约束
CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_code_owner
    ON invite_code (owner_user_id)
    WHERE owner_user_id IS NOT NULL;
```

D1 支持 SQLite 的部分索引（`WHERE` 子句），已确认。

---

## 2. 数据模型变更

### 2.1 `invite_code` 新增两列

```sql
ALTER TABLE invite_code ADD COLUMN owner_user_id TEXT;      -- NULL = 管理员码
ALTER TABLE invite_code ADD COLUMN signup_bonus INTEGER;    -- 原始计费单位；NULL = 用全局默认
```

**D1 的 `ALTER TABLE ADD COLUMN` 重复执行会报错**，因此必须在
`db/index.ts` 里用 `PRAGMA table_info` 检查后再加——沿用既有 `ensureTokenOwnerColumn` 的写法。

### 2.2 全局配置存 `settings` 表，不新建表

key 如下（全部存在已有 `settings` 表里，用 `getSetting/saveSetting`）：

| setting key | 含义 | 默认值 | 取值范围 |
|---|---|---|---|
| `invite_reward_new_user` | 被邀请新用户到账（原始单位） | `5_000_000_000`（5 元） | 0 ~ 1e15 |
| `invite_reward_inviter` | 邀请者到账（原始单位） | `1_500_000_000`（1.5 元） | 0 ~ 1e15 |

`DEFAULT_NEW_USER_QUOTA` 从 `5_000_000_000` 改为 **`0`**（需求明确要求）。

### 2.3 赠送额度解析顺序（注册时）

```
走管理员码 → invite.signup_bonus ?? 0
走用户码   → global.invite_reward_new_user
```

注意：用户码的 `signup_bonus` 一律为 NULL，不允许用户自定义被邀请人拿多少——
否则用户可以自己调高来互相刷。

---

## 3. 注册流程改造（`registerEndpoint`）

现有逻辑是单条 INSERT + UPDATE 的 batch。新逻辑：

```
1. 校验邮箱 / 密码 / 邀请码（沿用）
2. 解析邀请码：owner_user_id、signup_bonus
3. 若 owner_user_id 非空（用户码）：
     a. 查 owner 账号，status 必须 active
     b. owner.email 必须 != 新邮箱（禁止自邀请）
4. 计算 newUserQuota：
     管理员码 → invite.signup_bonus ?? 0
     用户码   → globalInviteRewardNewUser
   计算 inviterReward：
     用户码 → globalInviteRewardInviter；管理员码 → 0
5. 一个 batch（事务）内完成四件事：
     - INSERT users（quota_total = newUserQuota，不写 DEFAULT）
     - UPDATE invite_code SET used_count + 1（带条件守卫）
     - 仅当插入了用户 且 inviterReward > 0 时：
         UPDATE users SET quota_total = quota_total + inviterReward WHERE id = owner
     - 仅用户码：把这条邀请关系写进邀请记录（见 3.1）
```

**关键顺序陷阱**：D1 batch 里语句按顺序执行，但 `UPDATE inviter` 不能依赖
「上一条 INSERT 的 changes」作为条件——batch 内的语句互相看不到 `meta`。
所以做法是：先 INSERT 用户，拿到 `insertChanges`；**若为 0 直接返回失败**；
只有 `insertChanges > 0` 时才执行第二个 batch 做加奖励。

也就是说**拆成两个 batch**，不能合成一个。代价是极小概率下（第一个 batch 成功、
第二个失败）会出现「用户注册成功但邀请者没拿到奖励」。这个降级方向是对的：
宁可少给邀请者 1.5 元，也不能出现「用户没注册成功但奖励发了」。

### 3.1 邀请记录表（必须新建，用来支撑「我邀请了谁」与防重放）

```sql
CREATE TABLE IF NOT EXISTS invite_record (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invite_code TEXT NOT NULL,
    inviter_user_id TEXT NOT NULL,
    invitee_user_id TEXT NOT NULL,
    invitee_email TEXT NOT NULL,
    reward_inviter INTEGER NOT NULL DEFAULT 0,
    reward_invitee INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_record_invitee
    ON invite_record (invitee_user_id);
CREATE INDEX IF NOT EXISTS idx_invite_record_inviter
    ON invite_record (inviter_user_id, created_at);
```

`invitee_user_id` 唯一索引是第二道防重放：就算邀请码流程出问题，同一账号也只能被记一次。

**必须进 `DB_INIT_QUERIES`**——前两轮的教训是「漏在初始化外面，换库就丢表」。

---

## 4. 新增后端接口

### 4.1 用户侧

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/user/invite` | 我的邀请码 + 已邀请列表 + 当前奖励规则 |
| POST | `/api/user/invite` | 创建我的邀请码（已有则报错） |
| PATCH | `/api/user/invite` | 改我的邀请码配置（可改 max_uses / expires_at / note） |

`GET /api/user/invite` 响应：

```jsonc
{
  "success": true,
  "data": {
    // 规则，用于前端展示「邀请一人你得 X 元，对方得 Y 元」
    "rules": { "inviterRewardRaw": 1500000000, "inviteeRewardRaw": 5000000000 },
    "code": {
      "code": "ABC12345",
      "maxUses": 10,
      "usedCount": 2,
      "expiresAt": null,
      "note": "我的邀请码"
    },
    // code 为 null 表示还没建过
    "invited": [
      { "email": "a***@example.com", "rewardRaw": 1500000000, "createdAt": "..." }
    ],
    "totalRewardRaw": 3000000000
  }
}
```

红线：
- `invited[].email` 必须**打码**（只留首字符 + 域名），不能让邀请者看到被邀请人完整邮箱。
- 绝不返回被邀请人的 `id` / `password_hash` / `quota_total`。

**不提供 DELETE**。原因见 1.1。

### 4.2 管理员侧

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/invite/rewards` | 读两个全局金额 |
| POST | `/api/admin/invite/rewards` | 改两个全局金额 |
| GET | `/api/admin/announcement` | 公告列表（含未发布） |
| POST | `/api/admin/announcement` | 新建 / 更新公告 |
| DELETE | `/api/admin/announcement/:id` | 删除公告 |

管理员邀请码接口扩展：`POST /api/admin/invite/:code` 的 body 新增
`signup_bonus_yuan`（数字，元），落库时 ×1e9 转原始单位。

### 4.3 公告（用户侧）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/user/announcement` | 已发布的公告 + 我的已读状态 |
| POST | `/api/user/announcement/:id/read` | 标记已读 |

响应要点：

```jsonc
{
  "data": {
    "items": [
      {
        "id": 3,
        "title": "服务升级通知",
        "body": "……",
        "forcePopup": true,
        "publishedAt": "2026-11-28T...",
        "read": false          // 当前用户的已读状态
      }
    ]
  }
}
```

`items` 只包含 `published = 1` 且（`published_at` 为空或已到）的公告，按 id 倒序。

**弹窗堆叠逻辑放前端**，但判定规则写在这里：
需要弹的 = `forcePopup === true && read === false` 的公告，按 id **升序**逐条弹
（先发先弹，符合直觉），每条点「已读」才进入下一条。

### 4.4 公告表

```sql
CREATE TABLE IF NOT EXISTS announcement (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    force_popup INTEGER NOT NULL DEFAULT 0,
    published INTEGER NOT NULL DEFAULT 1,
    published_at TEXT,
    created_by TEXT NOT NULL DEFAULT 'admin',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS announcement_read (
    announcement_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_announcement_published
    ON announcement (published, published_at);
```

两张表都必须进 `DB_INIT_QUERIES`。

`announcement_read` 不需要外键（D1 默认不强制），靠 `(announcement_id, user_id)` 主键天然去重。

---

## 5. 前端

### 5.1 新增页面

| 路由 | 组件 | 说明 |
|---|---|---|
| `/user/invite` | `UserInvite` | 我的邀请码、奖励规则、已邀请列表 |
| `/user/announcements` | `UserAnnouncements` | 公告列表（侧边栏入口） |

侧边栏顺序调整为：仪表盘 / 我的 Key / 模型广场 / 邀请好友 / 公告 / 兑换码。

### 5.2 强制弹窗

不做成独立页面，做成 `UserLayout` 里的一个全局组件 `AnnouncementPopup`：
挂载时拉 `/api/user/announcement`，取需要弹的，逐条弹 Dialog。
点「已读」→ POST 标记 → 本地从队列里移出 → 自动弹下一条。
最后一条关掉后不再拉取（本次会话内不重复弹）。

### 5.3 奖励规则要对用户可见

在 `/user/invite` 页面顶部用一句话说清：

> 通过我的邀请码注册 → 你得 ¥1.50，对方得 ¥5.00

数字来自后端 `rules`，不写死。同时说明「邀请码不可删除，只能修改配置」。

### 5.4 管理员页面

- `/invites` 页加：两个全局金额的编辑卡片；邀请码列表加「赠送额度」列与编辑项。
- 新增 `/announcements` 页：列表 / 新建 / 编辑 / 删除 / 强制弹窗开关 / 发布开关。

---

## 6. 验证标准

1. `npx tsc --noEmit` 零错误，`npx vite build` 通过。
2. 注册赠送额度测试（真实 SQL + 真实源码）：
   - 管理员码且 `signup_bonus = 3 元` → 新用户 3 元
   - 管理员码且 `signup_bonus = NULL` → 新用户 **0 元**
   - 用户码 → 新用户拿全局 `invite_reward_new_user`，邀请者拿 `invite_reward_inviter`
   - 邀请者被停用 → 邀请者拿 0，新用户照常拿
   - 自邀请 → 拒绝
   - 同一邀请码被两人抢最后一个名额 → 只有一人成功
3. 唯一约束测试：同一用户插入第二个邀请码必须失败。
4. 公告测试：已读后 `read=true`；强制弹窗只对未读生效；删除公告后不再出现。
5. 线上实测：管理员建邀请码 → 新号注册 → 双方额度都对。

---

## 7. 明确不做

- 不做邀请码删除（见 1.1）。
- 不做邀请排行榜 / 多级分销（需要另一套数据结构，且更危险）。
- 不做公告富文本编辑器（纯文本 + 换行，够用）。
- 不做公告定向推送（只做全员）。
- 不改动既有 Key 限额 / 模型广场 / 兑换码逻辑。
