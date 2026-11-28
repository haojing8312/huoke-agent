#!/usr/bin/env node
// 直接调用 Electron 宿主采集（绕过网关），用于调试采集层。
//
//   node bin/collect-once.mjs 起号 [maxVideos] [maxComments]
//
// 注意：不要在 PowerShell 里用 Invoke-WebRequest 发中文 body —— PS 会把字符串
// 按非 UTF-8 编码，中文关键字会变成 "??"，导致搜索页无结果。用本脚本或 node fetch。
const base = (process.env.HUOKE_HOST_URL || process.env.ALISHAN_HOST_URL) || 'http://127.0.0.1:8791';
const [keyword, maxVideos = '2', maxComments = '6'] = process.argv.slice(2);

if (!keyword) {
  console.error('用法: node bin/collect-once.mjs <关键词> [maxVideos] [maxComments]');
  process.exit(2);
}

console.log(`关键词: ${keyword}  (确认 UTF-8: ${Buffer.from(keyword).toString('hex')})`);

const t0 = Date.now();
const resp = await fetch(`${base}/collect`, {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ keyword, maxVideos: Number(maxVideos), maxComments: Number(maxComments) }),
});
const json = await resp.json();

console.log(`\n耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(`ok=${json.ok} ${json.message || ''}`);
console.log(`videos=${json.videos?.length ?? 0}  comments=${json.comments?.length ?? 0}`);

for (const v of (json.videos || []).slice(0, 3)) {
  console.log(`  [${v.id}] @${v.author} — ${String(v.title).slice(0, 50)}`);
}
console.log('\n评论样例:');
for (const c of (json.comments || []).slice(0, 6)) {
  console.log(`  [${c.author}](${c.time || '-'}·${c.ipLocation || '-'}) ${String(c.text).slice(0, 60)}`);
}
if (json.errors?.length) {
  console.log('\n错误:');
  for (const e of json.errors) console.log(`  - ${e.videoId}: ${e.message}`);
}
