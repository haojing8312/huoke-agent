#!/usr/bin/env node
// 垂直切片演示：起服务 → 建任务（夹具采集）→ 本地 AI 判定 → 入库 → 看板
//
//   node bin/demo.mjs            # 用默认关键词「起号」
//   node bin/demo.mjs 女装货源    # 自定义关键词
//
// 注意：会真实调用本地 AI CLI，4 条评论约 1~2 分钟。
import { start } from '../src/server.mjs';
import { config } from '../src/config.mjs';

const keyword = process.argv[2] || '起号';
const { server, url } = await start();
console.log(`\n网关: ${url}\n关键词: ${keyword}\n`);

const api = async (p, opt) => {
  const r = await fetch(`${url}${p}`, opt);
  const j = await r.json();
  if (!r.ok) throw new Error(`${p} → ${r.status} ${JSON.stringify(j)}`);
  return j;
};

try {
  const created = await api('/api/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keyword, source: 'fixture' }),
  });
  console.log(`任务已入队 runId=${created.runId}`);

  const t0 = Date.now();
  let lastStage = '';
  let final = null;
  while (Date.now() - t0 < 300_000) {
    const st = await api(`/api/runs?id=${created.runId}`);
    if (st.stage !== lastStage) {
      lastStage = st.stage;
      console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.stage}`);
    }
    if (st.status === 'done' || st.status === 'failed') {
      final = st;
      break;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  if (!final) throw new Error('等待超时');
  if (final.status === 'failed') throw new Error(`任务失败: ${final.error}`);

  const s = final.summary;
  console.log('\n─── 任务结果 ───');
  console.log(`视频 ${s.videos} / 评论 ${s.comments} / 判定 ${s.judged} / 线索 ${s.leads}（高意向 ${s.highIntention}）`);
  console.log('意向分布:', JSON.stringify(s.byIntent));
  if (s.errors?.length) console.log(`失败条目 ${s.errors.length}:`, JSON.stringify(s.errors.slice(0, 2)));

  const dash = await api('/api/dashboard');
  console.log('\n─── 看板 ───');
  console.log(JSON.stringify(dash.data, null, 2));

  const leads = await api('/api/leads?limit=10');
  console.log('\n─── 线索 ───');
  for (const l of leads.data) {
    console.log(`  [${l.is_high_intention ? '高' : '中'}] ${l.nickname}: ${String(l.content).slice(0, 40)}`);
  }
} finally {
  await new Promise((r) => server.close(r));
  console.log('\n数据库:', config.dbPath);
}
