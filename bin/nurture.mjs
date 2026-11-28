#!/usr/bin/env node
// 养号命令行。
//
//   node bin/nurture.mjs --keyword-hex=<utf8hex> --videos=3 --like=10          # dry-run（只浏览）
//   node bin/nurture.mjs --keyword-hex=<hex> --videos=3 --like=10 --engage --confirm   # 真实点赞
//
// 不传 keyword-hex 则走抖音推荐流。
import { fileURLToPath } from 'node:url';

const base = process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY || 'http://127.0.0.1:8790';
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};

const keyword = flag('keyword-hex') ? Buffer.from(flag('keyword-hex'), 'hex').toString('utf8') : '';
const live = args.includes('--engage');
const confirm = args.includes('--confirm');

if (!keyword) {
  console.error('必须提供 --keyword-hex（电脑版抖音当前没有可用的推荐流，养号只能按关键词进行）');
  console.error('生成 hex: node -e "console.log(Buffer.from(\'一件代发\').toString(\'hex\'))"');
  process.exit(2);
}

if (live && !confirm) {
  console.error('--engage 必须配合 --confirm（点赞是对真实创作者的动作）');
  process.exit(2);
}

const body = {
  keyword,
  videos: Number(flag('videos', 3)),
  likePercent: Number(flag('like', 10)),
  collectPercent: Number(flag('collect', 10)),
  sharePercent: Number(flag('share', 10)),
  dryRun: !live,
  confirm,
  force: args.includes('--force'),
};

console.log('请求:', JSON.stringify(body), keyword ? `(关键词=${keyword})` : '(推荐流)');
const t0 = Date.now();
const resp = await fetch(`${base}/api/nurture`, {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body),
});
const json = await resp.json().catch(() => ({}));

console.log(`\nHTTP ${resp.status}  耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
if (!json.ok) {
  console.error(`${json.code || ''} ${json.message || ''}`);
}
console.log(`mode=${json.mode} · 浏览=${json.viewed ?? 0} · 赞=${json.liked ?? 0} · 藏=${json.collected ?? 0} · 转=${json.shared ?? 0} · 落库=${json.recorded ?? 0}`);
if (json.wouldLike || json.wouldCollect || json.wouldShare) {
  console.log(`  会做: 赞=${json.wouldLike ?? 0} 藏=${json.wouldCollect ?? 0} 转=${json.wouldShare ?? 0}`);
}
for (const r of (json.results || []).slice(0, 6)) {
  const acts = (r.actions || [r.action]).join('+');
  const extra = r.shareVia ? `  转发=${r.shareVia}${r.copied ? ' 已复制:' + r.copied : ''}` : '';
  console.log(`  [${acts}] ${String(r.title || r.videoId).slice(0, 36)}  @${r.author || '-'}  时长=${(r.duration || 0).toFixed?.(1) ?? r.duration}s 看=${r.watchMs || 0}ms${extra}`);
}
if (json.statsAllTime) console.log('累计:', JSON.stringify(json.statsAllTime));
