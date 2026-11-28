#!/usr/bin/env node
// 作品发布驱动脚本。
//
//   node bin/publish.mjs open                                   # 只探测页面状态（默认）
//   node bin/publish.mjs fill --title-hex=<hex> --desc-hex=<hex>  # 填标题+正文，不提交
//   node bin/publish.mjs submit --confirm                        # 真正点发布（必须 --confirm）
//
// 前置：素材需已在该页面手动上传并解析完成（probe.uploadReady=true），
// 本脚本不负责选文件上传。
const base = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';

const args = process.argv.slice(2);
const stage = args[0] || 'open';
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
const fromHex = (h) => (h ? Buffer.from(h, 'hex').toString('utf8') : '');
const confirm = args.includes('--confirm');

if (!['open', 'fill', 'submit'].includes(stage)) {
  console.error('stage 只能是 open / fill / submit');
  process.exit(2);
}
if (stage === 'submit' && !confirm) {
  console.error('submit 模式必须加 --confirm（作品发布不可撤回）');
  process.exit(2);
}

const body = {
  stage,
  dryRun: stage === 'open',
  confirm,
};
const title = fromHex(flag('title-hex'));
const desc = fromHex(flag('desc-hex'));
if (title) body.title = title;
if (desc) body.description = desc;

console.log('请求:', JSON.stringify({ ...body, title: title && title.slice(0, 20), description: desc && desc.slice(0, 20) }));
const t0 = Date.now();
const resp = await fetch(`${base}/api/publish`, {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body),
});
const json = await resp.json();

console.log(`\nHTTP ${resp.status}  耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(JSON.stringify(json, null, 2));
