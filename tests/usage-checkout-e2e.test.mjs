// 端到端最小复现：直接调用真实的 checkoutUsageData，
// 用假 Response 模拟 kitool.ai「stream:false 却返回 text/event-stream」的行为。
// 目的：证明修复前 saveUsage 不被调用（漏计费/漏日志）、修复后被调用。
//
// 运行：node --experimental-strip-types tests/usage-checkout-e2e.test.mjs
// 若 strip-types 不可用，则退回：先 tsc 出 .js 再跑（见文件末尾说明）。

import { checkoutUsageData } from '../src/providers/shared/openai-stream-utils.ts';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  cond ? pass++ : fail++;
};

// ---- 场景 1：kitool 非流式，CT 是 event-stream，body 是完整 JSON ----
{
  const body = JSON.stringify({
    id: 'x',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content: 'hi' } }],
    usage: { prompt_tokens: 8, completion_tokens: 13, total_tokens: 21 },
  });
  const res = new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
  const saved = [];
  await checkoutUsageData(async (u) => { saved.push(u); }, res, { stream: false });
  check('kitool 非流式：saveUsage 被调用', saved.length === 1, `saved=${saved.length}`);
  check('kitool 非流式：token 数值正确', saved[0]?.prompt_tokens === 8 && saved[0]?.completion_tokens === 13);
}

// ---- 场景 2：标准 JSON 非流式 ----
{
  const res = new Response(
    JSON.stringify({ usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
  const saved = [];
  await checkoutUsageData(async (u) => { saved.push(u); }, res, { stream: false });
  check('标准 JSON 非流式：saveUsage 被调用', saved.length === 1, `saved=${saved.length}`);
}

// ---- 场景 3：真流式请求，不应在 checkoutUsageData 里记（交给 handleStreamResponse）----
{
  const res = new Response('data: {"choices":[]}\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
  const saved = [];
  await checkoutUsageData(async (u) => { saved.push(u); }, res, { stream: true });
  check('真流式：不在检查阶段重复记账', saved.length === 0, `saved=${saved.length}`);
}

// ---- 场景 4：HTML 错误页不应被当 JSON 解析 ----
{
  const res = new Response('<html>502</html>', {
    status: 502,
    headers: { 'content-type': 'text/html' },
  });
  const saved = [];
  await checkoutUsageData(async (u) => { saved.push(u); }, res, { stream: false });
  check('HTML 响应：不进解析、不记账', saved.length === 0, `saved=${saved.length}`);
}

// ---- 场景 5：JSON 里没有 usage 字段（上游不给）----
{
  const res = new Response(JSON.stringify({ id: 'x' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const saved = [];
  await checkoutUsageData(async (u) => { saved.push(u); }, res, { stream: false });
  check('无 usage 字段：不记账（保持 null 语义）', saved.length === 0, `saved=${saved.length}`);
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);