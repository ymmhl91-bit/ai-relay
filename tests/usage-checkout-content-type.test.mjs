// 最小复现：验证 checkoutUsageData 的 content-type 判定分支
// 用 node:sqlite 不需要，这里只验证分支决策，不碰网络

const cases = [
  { name: 'kitool 非流式: CT=text/event-stream, body=JSON, stream:false',
    ct: 'text/event-stream', isStreamReq: false, bodyIsJson: true, expectSave: true },
  { name: '正常 JSON: CT=application/json, stream:false',
    ct: 'application/json', isStreamReq: false, bodyIsJson: true, expectSave: true },
  { name: '真流式: CT=text/event-stream, stream:true',
    ct: 'text/event-stream', isStreamReq: true, bodyIsJson: false, expectSave: false },
  { name: '音频: CT=audio/mpeg',
    ct: 'audio/mpeg', isStreamReq: false, bodyIsJson: false, expectSave: 'audio' },
  { name: '二进制/HTML: CT=text/html',
    ct: 'text/html', isStreamReq: false, bodyIsJson: false, expectSave: false },
  { name: '无 CT: CT=""',
    ct: '', isStreamReq: false, bodyIsJson: true, expectSave: false },
];

// 复刻修复后的判定逻辑（与源码逐行对应）
function decide(ct, isStreamReq) {
  if (ct.startsWith('audio/')) return 'audio';
  const declaresStream = ct.includes('text/event-stream');
  if (declaresStream && isStreamReq) return 'delegate-stream';
  if (!declaresStream && !ct.includes('application/json')) return 'skip';
  return 'parse-json';
}

let pass = 0, fail = 0;
for (const c of cases) {
  const got = decide(c.ct, c.isStreamReq);
  const gotSaves = got === 'audio' || got === 'parse-json';
  const ok = c.expectSave === 'audio' ? got === 'audio' : gotSaves === c.expectSave;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}\n      -> ${got} (save=${gotSaves}, expect=${c.expectSave})`);
  ok ? pass++ : fail++;
}

// 额外：旧逻辑为何失败
console.log('\n--- 旧逻辑对照（kitool 非流式）---');
const oldDecide = (ct) => ct.includes('application/json') ? 'parse-json' : 'skip';
console.log('旧逻辑:', oldDecide('text/event-stream'), '=> 不扣费、不写日志');
console.log('新逻辑:', decide('text/event-stream', false), '=> 正常扣费并写日志');

// 额外：真 SSE 的 body 不可能被 JSON.parse 成功，验证 catch 兜底存在
console.log('\n--- 真 SSE body 解析 ---');
try {
  JSON.parse('data: {"choices":[]}\n\ndata: [DONE]\n');
  console.log('FAIL: 竟然解析成功了');
  fail++;
} catch {
  console.log('PASS  真 SSE body 解析抛错，会被 catch 吞掉，不影响主流程');
  pass++;
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);