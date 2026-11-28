#!/usr/bin/env node
// 提交一次采集任务，立即返回（不等待完成）。runId 写入 .data/last-run.txt 供后续查询。
//
//   node bin/task-submit.mjs --keyword-hex=<utf8hex> [--source=electron|fixture] [--videos=1] [--comments=4]
//
// 拆成 submit / status 两段，是为了在长轮询不稳定的环境（如某些 Windows 作业运行器）
// 里也能分段推进。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};

const keyword = flag('keyword-hex') ? Buffer.from(flag('keyword-hex'), 'hex').toString('utf8') : '';
if (!keyword) {
  console.error('需要 --keyword-hex=<utf8hex>');
  process.exit(2);
}

const body = {
  keyword,
  source: flag('source', 'fixture'),
  maxVideos: Number(flag('videos', 1)),
  maxComments: Number(flag('comments', 4)),
};

const r = await fetch(`${base}/api/tasks`, {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body),
});
const j = await r.json().catch(() => ({}));
if (!r.ok) {
  console.error(`提交失败 HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  process.exit(1);
}

fs.mkdirSync(path.join(ROOT, '.data'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.data', 'last-run.txt'), j.runId, 'utf8');

console.log(`已提交 runId=${j.runId}`);
console.log(`关键词=${keyword} source=${body.source} videos=${body.maxVideos} comments=${body.maxComments}`);
console.log(`查询: node bin/task-status.mjs ${j.runId}`);
