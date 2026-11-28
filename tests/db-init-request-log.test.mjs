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

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);