#!/usr/bin/env node
// 按昵称或主页链接解析出抖音 secUid。
//
//   node bin/resolve-user.mjs https://www.douyin.com/user/MS4wLjABAAAA...
//   node bin/resolve-user.mjs --hex=e8b5b7e58fb7      # 昵称的 UTF-8 hex
//
// 为什么支持 --hex：本机 PowerShell 5.1 会把中文 CLI 参数整个丢掉（argv 为空），
// 只有 URL / hex 这类纯 ASCII 参数能可靠传进来。
//
// 需要宿主已启动：node bin/host.mjs
const host = (process.env.HUOKE_HOST_URL || process.env.ALISHAN_HOST_URL) || 'http://127.0.0.1:8791';
const rawArg = process.argv[2];

if (!rawArg) {
  console.error('用法: node bin/resolve-user.mjs <主页链接 | --hex=昵称UTF8的hex>');
  process.exit(2);
}

const input = rawArg.startsWith('--hex=')
  ? Buffer.from(rawArg.slice('--hex='.length), 'hex').toString('utf8')
  : rawArg;

console.log(`输入: ${input}  (hex=${Buffer.from(input).toString('hex')})`);

const post = async (path, body) => {
  const r = await fetch(`${host}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  return r.json();
};

// 1) 直接给的是主页链接
const direct = input.match(/\/user\/([^/?#]+)/);
if (direct) {
  console.log(JSON.stringify({ secUid: direct[1], nickname: '(来自链接)', source: 'url' }, null, 2));
  process.exit(0);
}

// 2) 按昵称搜索用户
console.log(`按昵称搜索: ${input}`);
const url = `https://www.douyin.com/search/${encodeURIComponent(input)}?type=user`;
const nav = await post('/navigate', { url });
if (!nav.ok) {
  console.error('导航失败:', JSON.stringify(nav));
  process.exit(1);
}

// 用户结果也是异步渲染，轮询直到出结果
let result = null;
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 1500));
  const ev = await post('/eval', { op: 'userCards' });
  const n = ev?.result?.count ?? 0;
  if (n > 0) {
    result = ev.result;
    if (i >= 1) break; // 再等一轮让列表稳定
  }
}

if (!result || !result.count) {
  console.error('未解析到任何用户，可能被风控或搜索结果结构变化');
  process.exit(1);
}

// 3) 优先返回昵称精确匹配，否则回全部候选
const exact = result.users.filter((u) => u.nickname === input);
console.log(`候选 ${result.users.length} 个：`);
for (const u of result.users.slice(0, 15)) {
  const mark = u.nickname === input ? ' ★' : '';
  console.log(`  ${u.nickname}${mark}  ${u.secUid}`);
}

if (exact.length === 1) {
  console.log('\n唯一精确匹配:');
  console.log(JSON.stringify({ secUid: exact[0].secUid, nickname: exact[0].nickname, source: 'search' }, null, 2));
} else {
  console.log('\n没有唯一的精确匹配，请人工确认后用主页链接方式重试');
}
