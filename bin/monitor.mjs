#!/usr/bin/env node
// 监控任务命令行。
//
//   node bin/monitor.mjs list
//   node bin/monitor.mjs create --keyword-hex=<utf8hex> [--filter-hex=<hex>] [--videos=8] [--comments=30] [--interval-min=30]
//   node bin/monitor.mjs run <id> [--source=electron]
//   node bin/monitor.mjs detail <id>
//
// 为什么用 hex：本机 PowerShell 会把中文 CLI 参数整个丢弃（argv 为空），
// 只有纯 ASCII 参数能可靠传入。生成 hex 可在任意环境执行：
//   node -e "console.log(Buffer.from('一件代发').toString('hex'))"
const base = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
const fromHex = (h) => (h ? Buffer.from(h, 'hex').toString('utf8') : '');

async function api(path, opt) {
  const r = await fetch(`${base}${path}`, opt);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path} → ${r.status} ${JSON.stringify(j).slice(0, 240)}`);
  return j;
}

const post = (p, body) =>
  api(p, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (cmd === 'list') {
  const j = await api('/api/monitors');
  if (!j.data.length) {
    console.log('还没有监控任务。');
  } else {
    console.log('监控任务:');
    for (const t of j.data) {
      console.log(`  ${t.id}  「${t.keyword}」  status=${t.status}  round=${t.round}  命中=${t.matchedCount}  间隔=${Math.round(t.interval_ms / 60000)}min`);
    }
  }
} else if (cmd === 'create') {
  const keyword = fromHex(flag('keyword-hex'));
  if (!keyword) {
    console.error('需要 --keyword-hex=<utf8hex>');
    process.exit(2);
  }
  const filters = fromHex(flag('filter-hex'));
  const body = {
    keyword,
    filterKeywords: filters ? filters.split(',').map((s) => s.trim()).filter(Boolean) : [],
    maxVideos: Number(flag('videos', 8)),
    maxComments: Number(flag('comments', 30)),
    intervalMs: Number(flag('interval-min', 30)) * 60_000,
  };
  const j = await post('/api/monitors', body);
  console.log(`已创建监控任务: ${j.id}  「${keyword}」  过滤词=${body.filterKeywords.join('/') || '(无)'}`);
  console.log(`跑一轮: node bin/monitor.mjs run ${j.id} --source=electron`);
} else if (cmd === 'run') {
  const id = args[1];
  const source = flag('source', 'fixture');
  if (!id) {
    console.error('需要任务 id');
    process.exit(2);
  }
  const t0 = Date.now();
  const r = await post('/api/monitors/run', { id, source });
  console.log(`已入队 runId=${r.runId} source=${source}`);
  let last = '';
  for (;;) {
    await sleep(2500);
    const st = await api(`/api/runs?id=${r.runId}`);
    if (st.stage !== last) {
      last = st.stage;
      console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.stage}${st.round ? ` (第 ${st.round} 轮)` : ''}`);
    }
    if (st.status === 'done' || st.status === 'failed') {
      if (st.status === 'failed') {
        console.error('失败:', st.error);
        process.exit(1);
      }
      const s = st.summary || {};
      console.log('\n─── 本轮结果 ───');
      console.log(`第 ${s.round} 轮 | 视频 ${s.videos} | 评论 ${s.comments} | 预筛掉 ${s.prefilteredOut} | 判定 ${s.judged}`);
      console.log(`命中 ${s.matched}（新告警 ${s.newAlerts}） | 累计命中用户 ${s.matchedTotal}`);
      if (s.errors?.length) console.log(`失败 ${s.errors.length} 条:`, s.errors.slice(0, 2));
      break;
    }
    if (Date.now() - t0 > 900_000) {
      console.error('等待超时');
      process.exit(1);
    }
  }
} else if (cmd === 'detail') {
  const id = args[1];
  const j = await api(`/api/monitors/detail?id=${encodeURIComponent(id)}`);
  console.log(`任务「${j.task.keyword}」 status=${j.task.status} 轮次=${j.cycles.length}`);
  console.log(`命中用户 ${j.stats.matched} / 判定总数 ${j.stats.total}`);
  console.log('\n最近命中:');
  for (const m of j.matches.filter((x) => x.matched).slice(0, 10)) {
    let raw = {};
    try {
      raw = JSON.parse(m.raw_data || '{}');
    } catch {}
    console.log(`  [${raw.verdict?.intent || '?'}] ${m.nickname}  ${String(raw.comment?.text || '').slice(0, 40)}`);
  }
  console.log('\n轮次:');
  for (const c of j.cycles.slice(0, 8)) {
    console.log(`  round ${c.round}  ${c.status}  ${c.started_at ? new Date(c.started_at).toLocaleString('zh-CN', { hour12: false }) : ''}`);
  }
} else {
  console.error('用法: node bin/monitor.mjs <list|create|run|detail> [...]');
  process.exit(2);
}
