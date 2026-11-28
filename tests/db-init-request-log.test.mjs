// 验证 DB_INIT_QUERIES 的拼接结果能被真实 SQLite 完整执行
// 复刻 src/db/index.ts 的 getInitQuery() 逻辑，然后逐句 exec
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/db/index.ts', import.meta.url), 'utf8');

// 抽出 DB_INIT_QUERIES 模板字面量
const m = src.match(/const DB_INIT_QUERIES = `([\s\S]*?)`\n/);
if (!m) { console.error('FAIL 无法从源码抽出 DB_INIT_QUERIES'); process.exit(1); }
const raw = m[1];

// 与 getInitQuery() 完全一致的拼接逻辑
const getInitQuery = (s) => s.replace(/[\r\n]/g, "")
  .split(";")
  .map((q) => q.trim())
  .filter(Boolean)
  .join(";\n");

const sql = getInitQuery(raw);
const statements = sql.split(';\n').map(s => s.trim()).filter(Boolean);

console.log(`解析出 ${statements.length} 条语句`);

const db = new DatabaseSync(':memory:');
let pass = 0, fail = 0;
for (const st of statements) {
  try {
    db.exec(st + ';');
    pass++;
  } catch (e) {
    console.log(`FAIL  ${st.slice(0, 70).replace(/\s+/g, ' ')}...\n      ${e.message}`);
    fail++;
  }
}

// 关键：request_log 必须真的建出来了，且列齐全
const cols = db.prepare("PRAGMA table_info(request_log)").all().map(r => r.name);
const expected = ['id','user_id','api_key','model','channel_key','prompt_tokens',
  'completion_tokens','cached_tokens','total_tokens','cost_raw','stream',
  'status','latency_ms','upstream_latency_ms','error_code','created_at'];
const missing = expected.filter(c => !cols.includes(c));
console.log(missing.length === 0
  ? `PASS  request_log 建表成功，${cols.length} 列齐全`
  : `FAIL  request_log 缺列: ${missing.join(',')}`);
missing.length === 0 ? pass++ : fail++;

// 索引也要真的建出来
const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='request_log'").all().map(r => r.name);
const expectIdx = ['idx_request_log_user_time','idx_request_log_key_time','idx_request_log_created'];
const missIdx = expectIdx.filter(i => !idx.includes(i));
console.log(missIdx.length === 0
  ? `PASS  3 个索引齐全`
  : `FAIL  缺索引: ${missIdx.join(',')}`);
missIdx.length === 0 ? pass++ : fail++;

// 空值语义验证：cached_tokens 必须能存 NULL 且与 0 区分
db.exec(`INSERT INTO request_log (model, cached_tokens) VALUES ('a', NULL)`);
db.exec(`INSERT INTO request_log (model, cached_tokens) VALUES ('b', 0)`);
const rows = db.prepare("SELECT model, cached_tokens FROM request_log ORDER BY id").all();
const nullOk = rows[0].cached_tokens === null && rows[1].cached_tokens === 0;
console.log(nullOk ? 'PASS  NULL 与 0 在库里可区分' : `FAIL  NULL/0 混淆: ${JSON.stringify(rows)}`);
nullOk ? pass++ : fail++;

// ===== 兑换码表（用户侧 v2）：必须也在初始化 SQL 里，不能靠手工建 =====
const redeemCols = db.prepare("PRAGMA table_info(redemption_code)").all().map(r => r.name);
const expectRedeemCols = ['code','amount','max_uses','used_count','expires_at',
  'note','created_by','created_at','updated_at'];
const missRedeem = expectRedeemCols.filter(c => !redeemCols.includes(c));
console.log(missRedeem.length === 0
  ? `PASS  redemption_code 建表成功，${redeemCols.length} 列齐全`
  : `FAIL  redemption_code 缺列: ${missRedeem.join(',')}`);
missRedeem.length === 0 ? pass++ : fail++;

const redeemIdx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='redemption_code'").all().map(r => r.name);
const redeemIdxOk = redeemIdx.includes('idx_redemption_code_created');
console.log(redeemIdxOk ? 'PASS  redemption_code 索引已建' : `FAIL  缺 idx_redemption_code_created: ${redeemIdx.join(',')}`);
redeemIdxOk ? pass++ : fail++;

// 兑换码的核心约束：used_count 与 max_uses 必须是整数，且条件更新语义正确
db.exec(`INSERT INTO redemption_code (code, amount, max_uses) VALUES ('RD-T1', 1000000000, 1)`);
const cond1 = db.prepare(
  `UPDATE redemption_code SET used_count = used_count + 1 WHERE code = 'RD-T1' AND used_count < max_uses`
).run();
const cond2 = db.prepare(
  `UPDATE redemption_code SET used_count = used_count + 1 WHERE code = 'RD-T1' AND used_count < max_uses`
).run();
const condOk = Number(cond1.changes) === 1 && Number(cond2.changes) === 0;
console.log(condOk
  ? 'PASS  条件更新：第一次 changes=1，第二次 changes=0（原子核销成立）'
  : `FAIL  条件更新异常: first=${cond1.changes}, second=${cond2.changes}`);
condOk ? pass++ : fail++;

const finalUsed = db.prepare(`SELECT used_count FROM redemption_code WHERE code = 'RD-T1'`).get().used_count;
console.log(finalUsed === 1 ? 'PASS  used_count 只加了一次' : `FAIL  used_count=${finalUsed}`);
finalUsed === 1 ? pass++ : fail++;;

// 金额与 used_count 都必须是 INTEGER 类型（否则加法会退化成浮点或字符串拼接）
const redeemTypes = Object.fromEntries(
  db.prepare("PRAGMA table_info(redemption_code)").all().map(r => [r.name, r.type])
);
const typeOk = redeemTypes.amount === 'INTEGER'
  && redeemTypes.max_uses === 'INTEGER'
  && redeemTypes.used_count === 'INTEGER';
console.log(typeOk
  ? 'PASS  amount / max_uses / used_count 均为 INTEGER'
  : `FAIL  类型异常: ${JSON.stringify(redeemTypes)}`);
typeOk ? pass++ : fail++;

// ===== v3：invite_record / announcement / announcement_read 必须在初始化 SQL 里 =====
const v3Tables = {
  invite_record: ['id','invite_code','inviter_user_id','invitee_user_id',
    'invitee_email','reward_inviter','reward_invitee','created_at'],
  announcement: ['id','title','body','force_popup','published','published_at',
    'created_by','created_at','updated_at'],
  announcement_read: ['announcement_id','user_id','read_at'],
};

for (const [table, expected] of Object.entries(v3Tables)) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name);
  const missing = expected.filter(c => !cols.includes(c));
  console.log(missing.length === 0
    ? `PASS  ${table} 建表成功，${cols.length} 列齐全`
    : `FAIL  ${table} 缺列: ${missing.join(',')}`);
  missing.length === 0 ? pass++ : fail++;
}

// v3 关键索引：invite_record(invitee) 唯一 —— 防重放的第二道闸
const v3Idx = db.prepare(
  "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_invite_record_invitee','idx_invite_record_inviter','idx_announcement_published')"
).all().map(r => r.name);
const v3IdxOk = ['idx_invite_record_invitee','idx_invite_record_inviter','idx_announcement_published']
  .every(name => v3Idx.includes(name));
console.log(v3IdxOk ? 'PASS  v3 三个索引齐全' : `FAIL  缺 v3 索引: ${v3Idx.join(',')}`);
v3IdxOk ? pass++ : fail++;

// invite_record 唯一约束真的生效：同一 invitee 插两次必须失败
db.exec(`INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email) VALUES ('C1','inv1','invitee1','a@b.c')`);
let dupThrew = false;
try {
  db.exec(`INSERT INTO invite_record (invite_code, inviter_user_id, invitee_user_id, invitee_email) VALUES ('C1','inv1','invitee1','a@b.c')`);
} catch {
  dupThrew = true;
}
console.log(dupThrew ? 'PASS  invite_record 同一被邀请人不能重复入账' : 'FAIL  唯一约束未生效');
dupThrew ? pass++ : fail++;

// announcement_read 主键去重：同一 (公告,用户) 插两次必须失败
db.exec(`INSERT INTO announcement (title, body) VALUES ('t','b')`);
db.exec(`INSERT INTO announcement_read (announcement_id, user_id) VALUES (1, 'u1')`);
let readDupThrew = false;
try {
  db.exec(`INSERT INTO announcement_read (announcement_id, user_id) VALUES (1, 'u1')`);
} catch {
  readDupThrew = true;
}
console.log(readDupThrew ? 'PASS  announcement_read 主键去重生效' : 'FAIL  已读主键未去重');
readDupThrew ? pass++ : fail++;

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);