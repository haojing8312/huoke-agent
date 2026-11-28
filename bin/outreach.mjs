#!/usr/bin/env node
// 触达驱动脚本（避免 PowerShell 中文 body 编码问题）。
//
//   node bin/outreach.mjs open              # 只打开会话（默认，最安全）
//   node bin/outreach.mjs type              # 打开并输入文本，但不发送
//   node bin/outreach.mjs send --confirm    # 真正发送（必须显式 --confirm）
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
const maxCount = Number(flag('max', 1));

if (!['open', 'type', 'send'].includes(stage)) {
  console.error('stage 只能是 open / type / send');
  process.exit(2);
}
if (stage === 'send' && !confirm) {
  console.error('send 模式必须加 --confirm（防止误发真人）');
  process.exit(2);
}

const body = {
  stage,
  dryRun: stage !== 'send',
  confirm,
  maxCount,
  minDelayMs: Number(flag('delay-min', 20000)),
  maxDelayMs: Number(flag('delay-max', 45000)),
};

console.log('请求:', JSON.stringify(body));
const t0 = Date.now();
const resp = await fetch(`${base}/api/outreach`, {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body),
});
const json = await resp.json();

console.log(`\nHTTP ${resp.status}  耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(JSON.stringify(json, null, 2));
