#!/usr/bin/env node
// 等待抖音扫码登录完成。
//   node bin/wait-login.mjs [最长秒数]
// 依赖已启动的宿主：node bin/host.mjs
const base = (process.env.HUOKE_HOST_URL || process.env.ALISHAN_HOST_URL) || 'http://127.0.0.1:8791';
const maxSec = Number(process.argv[2]) || 300;

const t0 = Date.now();
console.log(`等待登录（最长 ${maxSec}s）… 宿主: ${base}`);

let last = '';
while ((Date.now() - t0) / 1000 < maxSec) {
  try {
    const r = await fetch(`${base}/status`);
    const j = await r.json();
    if (j.loggedIn) {
      console.log(`\n✅ 已登录（用时 ${((Date.now() - t0) / 1000).toFixed(0)}s）`);
      console.log('cookie 信号:', JSON.stringify(j.login?.cookie?.signals));
      process.exit(0);
    }
    const state = `未登录 (cookie ${j.login?.cookie?.cookieCount ?? '?'} 个，无会话 cookie)`;
    if (state !== last) {
      last = state;
      console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${state}`);
    }
  } catch (err) {
    console.log(`  连接宿主失败: ${err.message}`);
  }
  await new Promise((r) => setTimeout(r, 3000));
}

console.error(`\n超时：${maxSec}s 内未检测到登录`);
process.exit(1);
