#!/usr/bin/env node
// 对一个已运行的网关提交任务并跟踪进度。
//
//   node bin/task.mjs 起号 electron 2 8
//   node bin/task.mjs 女装货源 fixture
//
// 参数: 关键词 [source=fixture|electron] [maxVideos] [maxComments]
const base = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';
const [keyword, source = 'fixture', maxVideos = '3', maxComments = '12'] = process.argv.slice(2);

if (!keyword) {
  console.error('用法: node bin/task.mjs <关键词> [fixture|electron] [maxVideos] [maxComments]');
  process.exit(2);
}

const api = async (p, opt) => {
  const r = await fetch(`${base}${p}`, opt);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} → ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
};

console.log(`提交任务: keyword=${keyword} source=${source} videos=${maxVideos} comments=${maxComments}`);
const created = await api('/api/tasks', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    keyword,
    source,
    maxVideos: Number(maxVideos),
    maxComments: Number(maxComments),
  }),
});
console.log(`runId=${created.runId}`);

const t0 = Date.now();
let lastStage = '';
let final = null;
const timeoutMs = Number((process.env.HUOKE_TASK_TIMEOUT_MS || process.env.ALISHAN_TASK_TIMEOUT_MS)) || 900_000;

while (Date.now() - t0 < timeoutMs) {
  const st = await api(`/api/runs?id=${created.runId}`);
  if (st.stage !== lastStage) {
    lastStage = st.stage;
    console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.stage}`);
  }
  if (st.status === 'done' || st.status === 'failed') {
    final = st;
    break;
  }
  await new Promise((r) => setTimeout(r, 3000));
}

if (!final) {
  console.error('等待超时');
  process.exit(1);
}
if (final.status === 'failed') {
  console.error(`任务失败: ${final.error}${final.code ? ` (${final.code})` : ''}`);
  process.exit(1);
}

const s = final.summary;
console.log('\n─── 任务结果 ───');
console.log(
  `视频 ${s.videos} / 评论 ${s.comments} / 判定 ${s.judged} / 线索 ${s.leads}（高意向 ${s.highIntention}）`,
);
console.log('意向分布:', JSON.stringify(s.byIntent));
if (s.errors?.length) {
  console.log(`失败条目 ${s.errors.length}:`);
  for (const e of s.errors.slice(0, 3)) console.log(`  - ${e.message}`);
}

const dash = await api('/api/dashboard');
console.log('\n─── 看板 ───');
console.log(JSON.stringify(dash.data));

const leads = await api('/api/leads?limit=10');
console.log('\n─── 线索 ───');
for (const l of leads.data) {
  console.log(`  [${l.is_high_intention ? '高' : '中'}] ${l.nickname}: ${String(l.content).slice(0, 50)}`);
}
