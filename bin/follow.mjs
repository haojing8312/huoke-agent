#!/usr/bin/env node
// 关注驱动脚本。
//
//   node bin/follow.mjs open              # 只打开主页探测关注状态（默认，最安全）
//   node bin/follow.mjs click --confirm   # 真正点关注（必须 --confirm）
//
// 可选: --max=<n>  --delay-min=<ms>  --delay-max=<ms>
const base = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';

const args = process.argv.slice(2);
const stage = args[0] || 'open';
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : dflt;
};
const confirm = args.includes('--confirm');

if (!['open', 'click'].includes(stage)) {
  console.error('stage 只能是 open / click');
  process.exit(2);
}
if (stage === 'click' && !confirm) {
  console.error('click 模式必须加 --confirm（防止误关注真实用户）');
  process.exit(2);
}

const body = {
  stage,
  dryRun: stage !== 'click',
  confirm,
  maxCount: Number(flag('max', 1)),
  minDelayMs: Number(flag('delay-min', 15000)),
  maxDelayMs: Number(flag('delay-max', 35000)),
};

console.log('请求:', JSON.stringify(body));
const t0 = Date.now();
const resp = await fetch(`${base}/api/follow`, {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body),
});
const json = await resp.json();

console.log(`\nHTTP ${resp.status}  耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(JSON.stringify(json, null, 2));
