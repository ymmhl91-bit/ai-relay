#!/usr/bin/env node
/**
 * CI 部署前处理：把 D1 database_id 与 Analytics Engine 数据集名注入 wrangler.jsonc
 *
 * 用法（在仓库根目录）：
 *   node scripts/ci-prepare.mjs
 *
 * 环境变量（由 GitHub Actions 注入）：
 *   CLOUDFLARE_API_TOKEN  必填，否则 wrangler 无法调用 API
 *   CLOUDFLARE_ACCOUNT_ID 必填
 *   D1_DATABASE_ID        可选；留空则按名字查找，找不到就新建
 *   D1_DATABASE_NAME      默认 one-api-workers
 *   AE_DATASET            默认 usage_events_by_token
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const DB_NAME = process.env.D1_DATABASE_NAME || 'one-api-workers';
const AE_DATASET = process.env.AE_DATASET || 'usage_events_by_token';

function die(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

/** 跑命令；失败时把 stdout/stderr 一起抛出来，方便定位 */
function run(cmd) {
  try {
    return execSync(cmd, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    }).trim();
  } catch (e) {
    const out = [e.stdout, e.stderr].filter(Boolean).join('\n').trim();
    const err = new Error(out || e.message);
    err.cmd = cmd;
    throw err;
  }
}

function assertCredentials() {
  const missing = [];
  if (!process.env.CLOUDFLARE_API_TOKEN) missing.push('CLOUDFLARE_API_TOKEN');
  if (!process.env.CLOUDFLARE_ACCOUNT_ID) missing.push('CLOUDFLARE_ACCOUNT_ID');
  if (missing.length) {
    die(
      `缺少 Cloudflare 凭据：${missing.join('、')}\n` +
      `  请在 GitHub 仓库 Settings → Secrets and variables → Actions 添加：\n` +
      `    CLOUDFLARE_API_TOKEN   （Account: Workers Scripts:Edit / D1:Edit / Account Analytics:Read / Workers Analytics Engine:Edit）\n` +
      `    CLOUDFLARE_ACCOUNT_ID  （控制台右侧栏的 32 位十六进制）\n` +
      `    ADMIN_TOKEN            （管理后台登录密码，openssl rand -hex 32）\n` +
      `  详见 README.DEPLOY.md`
    );
  }
}

/** 去掉 jsonc 注释，仅用于本地解析（不写回） */
function stripJsonc(text) {
  let out = '';
  let inStr = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inLine) {
      if (c === '\n') { inLine = false; out += c; }
      continue;
    }
    if (inBlock) {
      if (c === '*' && n === '/') { inBlock = false; i++; }
      continue;
    }
    if (inStr) {
      out += c;
      if (c === '\\') { out += n; i++; }
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    out += c;
  }
  return out;
}

function listDatabases() {
  const raw = run('npx wrangler d1 list --json');
  const start = raw.indexOf('[');
  if (start < 0) return [];
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    return [];
  }
}

assertCredentials();

let dbId = (process.env.D1_DATABASE_ID || '').trim();

if (!dbId) {
  let dbs = [];
  try {
    dbs = listDatabases();
  } catch (e) {
    die(
      `wrangler d1 list 失败，通常是 API Token 权限不足。\n` +
      `  需要 Account 级：Workers Scripts:Edit、D1:Edit、Workers Analytics Engine:Edit、Account Analytics:Read\n` +
      `  原始错误：${e.message}`
    );
  }

  const hit = dbs.find((d) => d.name === DB_NAME);
  if (hit) {
    dbId = hit.uuid || hit.id;
    console.log(`复用已有 D1 数据库 ${DB_NAME}: ${dbId}`);
  } else {
    console.log(`未找到 D1 数据库 ${DB_NAME}，正在创建…`);
    let created;
    try {
      created = run(`npx wrangler d1 create ${DB_NAME}`);
    } catch (e) {
      die(`创建 D1 数据库失败：${e.message}`);
    }
    const m = created.match(/"database_id"\s*:\s*"([0-9a-f-]{36})"/i);
    if (!m) die(`创建 D1 成功但没解析到 database_id，原始输出：\n${created}`);
    dbId = m[1];
    console.log(`已创建 D1 数据库 ${DB_NAME}: ${dbId}`);
  }
}

// 写回配置：只替换 database_id / database_name / dataset，保留注释与其余内容
const file = 'wrangler.jsonc';
let src = readFileSync(file, 'utf8');

src = src.replace(
  /("binding"\s*:\s*"DB"[\s\S]*?"database_id"\s*:\s*")[^"]*(")/,
  (_m, a, b) => a + dbId + b
);
src = src.replace(
  /("database_name"\s*:\s*")[^"]*(")/,
  (_m, a, b) => a + DB_NAME + b
);
src = src.replace(
  /("analytics_engine_datasets"\s*:\s*\[[\s\S]*?"dataset"\s*:\s*")[^"]*(")/,
  (_m, a, b) => a + AE_DATASET + b
);

writeFileSync(file, src);

const parsed = JSON.parse(stripJsonc(src));
const d1 = parsed.d1_databases?.[0];
if (!d1 || d1.database_id !== dbId) die('注入失败：database_id 不匹配');

console.log('✓ wrangler.jsonc 就绪');
console.log(`  D1: ${d1.binding} -> ${d1.database_name} (${d1.database_id})`);

const ae = parsed.analytics_engine_datasets?.[0];
if (ae) {
  console.log(`  AE: ${ae.binding} -> ${ae.dataset}`);
} else {
  console.log('  AE: 未配置（Analytics Engine 未开通），用量统计走 D1，功能不受影响');
}