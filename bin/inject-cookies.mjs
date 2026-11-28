#!/usr/bin/env node
// 把导出的 Cookie 注入到 CDP 浏览器，恢复登录态。
//
// 用法：node bin/inject-cookies.mjs [cookies.json] [端口] [域名过滤]
//
// 说明：抖音的会话 cookie 必须落在 douyin.com 域下；注入后需刷新页面才生效。

import { Cdp } from '../src/collect/cdp.mjs';
import fs from 'node:fs/promises';

const file = process.argv[2] || '.data/cookies.json';
const port = Number(process.argv[3] || process.env.CDP_PORT || 9361);
const domainFilter = process.argv[4] || 'douyin.com';

const raw = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
if (raw.error) {
  console.error('cookie 导出失败:', raw.error);
  process.exit(2);
}

// Chromium 的 expires_utc = 自 1601-01-01 起的微秒数
const CHROME_EPOCH = 11644473600;
const toUnix = (utc) => (utc ? Math.round(utc / 1e6 - CHROME_EPOCH) : -1);
const SAME_SITE = ['Unspecified', 'None', 'Lax', 'Strict'];

const cookies = [];
let skipped = 0;
for (const c of raw.cookies || []) {
  if (!(c.host || '').includes(domainFilter)) continue;
  if (!c.value) {
    skipped += 1;
    continue;
  }
  cookies.push({
    name: c.name,
    value: c.value,
    domain: c.host,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httponly,
    sameSite: SAME_SITE[c.samesite] || 'Unspecified',
    ...(c.expires ? { expires: toUnix(c.expires) } : {}),
  });
}

const cdp = await Cdp.attach(port);
await cdp.send('Network.enable');
// 先落到 about:blank，避免被目标站的重定向打断
try {
  await cdp.navigate('about:blank');
} catch {
  /* 忽略 */
}

await cdp.send('Storage.setCookies', { cookies }, 30000);
const after = await cdp.send('Network.getAllCookies');
const dy = (after.cookies || []).filter((c) => (c.domain || '').includes(domainFilter));
const have = new Set(dy.map((c) => c.name));

console.log(`注入 ${cookies.length} 条（跳过无值 ${skipped} 条）`);
console.log('注入后 douyin cookie 数 =', dy.length);
for (const k of ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt', 'uid_tt', 'ttwid']) {
  console.log(`  ${k}: ${have.has(k) ? 'OK' : 'MISSING'}`);
}
cdp.close();
