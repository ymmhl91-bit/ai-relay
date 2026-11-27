#!/usr/bin/env node
/**
 * CI 部署前处理：把 D1 database_id 与 Analytics Engine 数据集名注入 wrangler.jsonc
 *
 * 用法（在仓库根目录）：
 *   node scripts/ci-prepare.mjs
 *
 * 依赖环境变量（由 GitHub Actions 提供）：
 *   D1_DATABASE_ID   D1 数据库 ID（可选；缺失时脚本自行调用 wrangler d1 list 查找/创建）
 *   D1_DATABASE_NAME 默认 one-api-workers
 *   AE_DATASET       默认 usage_events_by_token
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const DB_NAME = process.env.D1_DATABASE_NAME || 'one-api-workers';
const AE_DATASET = process.env.AE_DATASET || 'usage_events_by_token';

function run(cmd) {
  return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

/** 去掉 jsonc 注释，仅用于本地解析（不会写回） */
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
  try {
    const raw = run('npx wrangler d1 list --json');
    const start = raw.indexOf('[');
    return JSON.parse(raw.slice(start));
  } catch (e) {
    console.error('wrangler d1 list 失败：', e.message);
    return [];
  }
}

let dbId = (process.env.D1_DATABASE_ID || '').trim();

if (!dbId) {
  const dbs = listDatabases();
  const hit = dbs.find((d) => d.name === DB_NAME);
  if (hit) {
    dbId = hit.uuid || hit.id;
    console.log(`复用已有 D1 数据库 ${DB_NAME}: ${dbId}`);
  } else {
    console.log(`未找到 D1 数据库 ${DB_NAME}，正在创建…`);
    const created = run(`npx wrangler d1 create ${DB_NAME}`);
    const m = created.match(/"database_id"\s*:\s*"([0-9a-f-]{36})"/i);
    if (!m) {
      console.error('创建 D1 失败，原始输出：\n' + created);
      process.exit(1);
    }
    dbId = m[1];
    console.log(`已创建 D1 数据库 ${DB_NAME}: ${dbId}`);
  }
}

// 写回配置：只替换 database_id 与 analytics dataset，保留其余内容与注释
const file = 'wrangler.jsonc';
let src = readFileSync(file, 'utf8');

src = src.replace(
  /("binding"\s*:\s*"DB"[\s\S]*?"database_id"\s*:\s*")[^"]*(")/,
  (_m, a, b) => a + dbId + b
);

src = src.replace(
  /("analytics_engine_datasets"\s*:\s*\[[\s\S]*?"dataset"\s*:\s*")[^"]*(")/,
  (_m, a, b) => a + AE_DATASET + b
);

src = src.replace(
  /("database_name"\s*:\s*")[^"]*(")/,
  (_m, a, b) => a + DB_NAME + b
);

writeFileSync(file, src);

// 校验能正常解析
const parsed = JSON.parse(stripJsonc(src));
const d1 = parsed.d1_databases?.[0];
const ae = parsed.analytics_engine_datasets?.[0];
if (!d1 || d1.database_id !== dbId) {
  console.error('注入失败：database_id 不匹配');
  process.exit(1);
}
console.log(`✓ wrangler.jsonc 就绪`);
console.log(`  D1: ${d1.binding} -> ${d1.database_name} (${d1.database_id})`);
console.log(`  AE: ${ae?.binding} -> ${ae?.dataset}`);
