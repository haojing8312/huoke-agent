#!/usr/bin/env node
// 查询一次任务的进度/结果（一次调用即返回，不轮询）。
//
//   node bin/task-status.mjs            # 查最后一次提交的任务
//   node bin/task-status.mjs <runId>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';

let runId = process.argv[2];
if (!runId) {
  try {
    runId = fs.readFileSync(path.join(ROOT, '.data', 'last-run.txt'), 'utf8').trim();
  } catch {
    console.error('没有指定 runId，也没有历史记录。先跑 bin/task-submit.mjs');
    process.exit(2);
  }
}

const r = await fetch(`${base}/api/runs?id=${encodeURIComponent(runId)}`);
const j = await r.json().catch(() => ({}));
if (!r.ok) {
  console.error(`查询失败 HTTP ${r.status}`);
  process.exit(1);
}

console.log(`runId=${runId}  status=${j.status}  stage=${j.stage}`);
if (j.error) console.log(`error: ${j.error}${j.code ? ` (${j.code})` : ''}`);

const s = j.summary;
if (s) {
  console.log(`第 ${s.round ?? '-'} 轮 | 视频 ${s.videos ?? 0} | 评论 ${s.comments ?? 0} | 判定 ${s.judged ?? 0} | 线索 ${s.leads ?? 0}`);
  if (s.byIntent) console.log('意向分布:', JSON.stringify(s.byIntent));
  if (s.errors?.length) console.log(`失败 ${s.errors.length} 条:`, JSON.stringify(s.errors.slice(0, 2)));
}
process.exitCode = j.status === 'failed' ? 1 : 0;
