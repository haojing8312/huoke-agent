#!/usr/bin/env node
// 把采集结果渲染成 Markdown 报告。
//
//   node bin/comments-to-md.mjs <采集JSON> [输出MD路径]

import fs from 'node:fs/promises';
import path from 'node:path';

const inPath = process.argv[2];
if (!inPath) {
  console.error('用法: node bin/comments-to-md.mjs <采集JSON> [输出MD路径]');
  process.exit(2);
}

const data = JSON.parse((await fs.readFile(inPath, 'utf8')).replace(/^\uFEFF/, ''));

// ── 时间格式化（抖音时间为东八区）──
const TZ = 8 * 3600 * 1000;
const pad = (n) => String(n).padStart(2, '0');
function fmtTime(unixSec) {
  if (!unixSec) return '';
  const d = new Date(unixSec * 1000 + TZ * 0 + 0); // unix 本身是绝对时刻，按东八区展示
  const t = new Date(unixSec * 1000);
  const cn = new Date(t.getTime() + TZ);
  return `${cn.getUTCFullYear()}-${pad(cn.getUTCMonth() + 1)}-${pad(cn.getUTCDate())} ${pad(cn.getUTCHours())}:${pad(cn.getUTCMinutes())}`;
}
function fmtNow() {
  const cn = new Date(Date.now() + TZ);
  return `${cn.getUTCFullYear()}-${pad(cn.getUTCMonth() + 1)}-${pad(cn.getUTCDate())} ${pad(cn.getUTCHours())}:${pad(cn.getUTCMinutes())} (UTC+8)`;
}

// ── 数据整理 ──
const all = data.comments || [];
const top = all.filter((c) => !c.parentCid);
const replies = all.filter((c) => c.parentCid);
const byParent = new Map();
for (const r of replies) {
  if (!byParent.has(r.parentCid)) byParent.set(r.parentCid, []);
  byParent.get(r.parentCid).push(r);
}

const num = (v) => {
  if (typeof v === 'number') return v;
  const s = String(v || '').replace(/,/g, '');
  if (/万|w/i.test(s)) return Math.round(parseFloat(s) * 10000) || 0;
  return Number(s) || 0;
};

const stats = data.video?.stats || {};
const digg = num(stats.digg);
const commentTotal = num(stats.comments) || data.totalTopLevel;
const collect = num(stats.collect);
const share = num(stats.share);

// 文本清洗：去掉换行、压缩空白，避免破坏 Markdown 结构
const clean = (s) => String(s || '').replace(/\r/g, '').replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
const quote = (s) =>
  clean(s)
    .split(/(?<=。)|(?<=！)|(?<=？)/)
    .filter(Boolean)
    .map((seg) => `> ${seg.trim()}`)
    .join('\n> \n');

// 地域统计
const ipCount = new Map();
for (const c of top) {
  const k = (c.ipLocation || '未知').trim() || '未知';
  ipCount.set(k, (ipCount.get(k) || 0) + 1);
}
const ipTop = [...ipCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

// 作者榜（按总点赞）
const authorLikes = new Map();
for (const c of all) {
  const a = c.author || '匿名';
  const cur = authorLikes.get(a) || { likes: 0, n: 0 };
  authorLikes.set(a, { likes: cur.likes + (c.diggCount || 0), n: cur.n + 1 });
}
const authorTop = [...authorLikes.entries()]
  .filter(([, v]) => v.likes > 0)
  .sort((a, b) => b[1].likes - a[1].likes)
  .slice(0, 12);

// 活跃日期分布
const dayCount = new Map();
for (const c of top) {
  if (!c.createTime) continue;
  const cn = new Date(c.createTime * 1000 + TZ);
  const k = `${cn.getUTCFullYear()}-${pad(cn.getUTCMonth() + 1)}-${pad(cn.getUTCDate())}`;
  dayCount.set(k, (dayCount.get(k) || 0) + 1);
}
const dayTop = [...dayCount.entries()].sort((a, b) => a[0].localeCompare(b[0]));

// ── 生成 Markdown ──
const L = [];
const videoId = data.videoId;
const title = data.videoTitle || '（未取到标题）';
const author = data.video?.author || '（未取到）';

L.push(`# 抖音视频评论全量导出`);
L.push('');
L.push(`**视频标题**：${clean(title)}`);
L.push('');
L.push(`**作者**：${author}`);
L.push('');
L.push(`**视频链接**：<https://www.douyin.com/video/${videoId}>`);
L.push('');
L.push(`**发布时间**：${data.video?.publishTime || '—'}`);
L.push('');
L.push(`**采集时间**：${fmtNow()}`);
L.push('');
L.push(`**采集方式**：复用登录态浏览器会话，在页面上下文内游标分页调用 \`/aweme/v1/web/comment/list/\`（一级）与 \`/comment/list/reply/\`（二级回复），非 DOM 抓取，不存在“滚动到底只看到部分”的截断。`);
L.push('');
L.push('---');
L.push('');

// 概览
L.push('## 一、采集概览');
L.push('');
L.push('| 指标 | 数值 |');
L.push('| --- | --- |');
L.push(`| 接口声明评论总数 | **${data.totalTopLevel ?? '—'}** |`);
L.push(`| 一级评论实采 | **${top.length}** |`);
L.push(`| 二级回复实采 | **${replies.length}** |`);
L.push(`| 有回复的一级评论 | ${byParent.size} |`);
L.push(`| 合计条目 | **${all.length}** |`);
L.push(`| 分页轮次 | ${data.pages?.length ?? '—'}（末页 has_more=${data.pages?.[data.pages.length - 1]?.hasMore ?? '—'}） |`);
L.push(`| 覆盖状态 | ${data.pages?.[data.pages.length - 1]?.hasMore === 0 ? '✅ 已抓完（has_more=0）' : '⚠️ 未到底'} |`);
L.push('');
L.push('**视频互动数据**');
L.push('');
L.push('| 点赞 | 评论 | 收藏 | 分享 |');
L.push('| --- | --- | --- | --- |');
L.push(`| ${digg || '—'} | ${commentTotal || '—'} | ${collect || '—'} | ${share || '—'} |`);
L.push('');

// 互动解读
L.push('**互动结构**');
L.push('');
const ratio = top.length ? (replies.length / top.length).toFixed(2) : '0';
const likesPerComment = top.length ? (top.reduce((a, c) => a + (c.diggCount || 0), 0) / top.length).toFixed(1) : '0';
L.push(`- 评论/点赞比：**${digg ? ((commentTotal / digg) * 100).toFixed(1) + '%' : '—'}**（评论数 ÷ 点赞数）`);
L.push(`- 回复/一级评论比：**${ratio}**（说明讨论是否成串）`);
L.push(`- 一级评论平均点赞：**${likesPerComment}**`);
L.push('');

// 热门 Top 20
const hot = [...top].sort((a, b) => (b.diggCount || 0) - (a.diggCount || 0)).slice(0, 20);
L.push('---');
L.push('');
L.push('## 二、热门评论 Top 20（按点赞）');
L.push('');
for (const [i, c] of hot.entries()) {
  const rs = byParent.get(c.cid) || [];
  L.push(`### ${i + 1}. ${clean(c.author) || '匿名'} · 👍 ${c.diggCount || 0} · 💬 ${c.replyCount || 0}`);
  L.push('');
  const metaBits = [c.ipLocation && `IP：${c.ipLocation}`, c.createTime && `时间：${fmtTime(c.createTime)}`].filter(Boolean);
  if (metaBits.length) {
    L.push(`<sub>${metaBits.join(' · ')}</sub>`);
    L.push('');
  }
  L.push(quote(c.text));
  L.push('');
  if (rs.length) {
    for (const r of rs.slice(0, 6)) {
      L.push(`- **${clean(r.author) || '匿名'}**（${r.ipLocation || '—'}）：${clean(r.text)}`);
    }
    if (rs.length > 6) L.push(`- ……另有 ${rs.length - 6} 条回复，见下方全量清单`);
    L.push('');
  }
}

// 全量清单
L.push('---');
L.push('');
L.push(`## 三、全部评论（一级 ${top.length} 条 · 回复 ${replies.length} 条）`);
L.push('');
L.push(`> 顺序沿用抖音接口返回（热度 + 时间混排）；每条下方缩进行为该评论的回复。`);
L.push('');

for (const [i, c] of top.entries()) {
  const rs = byParent.get(c.cid) || [];
  const bits = [
    `#${i + 1}`,
    c.ipLocation ? `📍${c.ipLocation}` : '',
    c.createTime ? `🕒${fmtTime(c.createTime)}` : '',
    `👍${c.diggCount || 0}`,
  ].filter(Boolean);
  L.push(`**${clean(c.author) || '匿名'}** <sub>${bits.join(' · ')}</sub>`);
  L.push('');
  L.push(quote(c.text));
  L.push('');
  if (rs.length) {
    for (const r of rs) {
      const rb = [r.ipLocation ? `📍${r.ipLocation}` : '', r.createTime ? `🕒${fmtTime(r.createTime)}` : '', `👍${r.diggCount || 0}`]
        .filter(Boolean)
        .join(' · ');
      L.push(`  - ↳ **${clean(r.author) || '匿名'}** <sub>${rb}</sub>：${clean(r.text)}`);
    }
    L.push('');
  }
}

// 统计
L.push('---');
L.push('');
L.push('## 四、分布统计');
L.push('');
L.push('### 4.1 评论者地域 Top 12');
L.push('');
L.push('| 地区 | 条数 | 占比 |');
L.push('| --- | --- | --- |');
for (const [k, v] of ipTop) {
  L.push(`| ${k} | ${v} | ${((v / top.length) * 100).toFixed(1)}% |`);
}
L.push(`| 其他 | ${top.length - ipTop.reduce((a, [, v]) => a + v, 0)} | — |`);
L.push('');

L.push('### 4.2 高赞作者 Top 12');
L.push('');
L.push('| 作者 | 累计点赞 | 评论数 |');
L.push('| --- | --- | --- |');
for (const [k, v] of authorTop) L.push(`| ${k} | ${v.likes} | ${v.n} |`);
L.push('');

if (dayTop.length) {
  L.push('### 4.3 评论时间分布');
  L.push('');
  L.push('| 日期 | 一级评论数 |');
  L.push('| --- | --- |');
  for (const [k, v] of dayTop) L.push(`| ${k} | ${v} |`);
  L.push('');
}

// 附录
L.push('---');
L.push('');
L.push('## 五、字段说明与限制');
L.push('');
L.push('| 字段 | 含义 |');
L.push('| --- | --- |');
L.push('| `cid` | 评论唯一 ID（去重依据） |');
L.push('| `author` / `secUid` | 昵称与用户主页 sec_uid（可拼 `https://www.douyin.com/user/<secUid>`） |');
L.push('| `diggCount` | 该条评论点赞数 |');
L.push('| `replyCount` | 该条评论的回复总数（接口声明） |');
L.push('| `ipLocation` | 评论者 IP 属地（平台展示值） |');
L.push('| `createTime` | 评论时间（Unix 秒，按 UTC+8 渲染） |');
L.push('| `depth` / `parentCid` | 0 = 一级评论；≥1 = 回复，`parentCid` 指向所属一级评论 |');
L.push('');
L.push('**已知限制**');
L.push('');
L.push('1. 评论总数以接口 `total` 为准，它**包含回复**；一级评论数以 `has_more=0` 时的实采条数为准。');
L.push('2. 若评论被作者删除、仅自己可见或触发平台折叠，接口不会返回，无法补抓。');
L.push('3. 二级回复按评论逐条拉取，单条上限 300 条；超过上限的长楼会在字段中保留 `replyCount` 原值供核对。');
L.push('4. 数据为平台公开内容，仅用于内容分析与选题研究；批量再分发涉及个人信息合规风险。');
L.push('');

const outPath = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.resolve('output', `抖音评论_${videoId}.md`);
await fs.mkdir(path.dirname(outPath), { recursive: true });
await fs.writeFile(outPath, L.join('\n'), 'utf8');

console.log(`已生成: ${outPath}`);
console.log(`一级 ${top.length} 条 / 回复 ${replies.length} 条 / 合计 ${all.length} 条 / ${(L.join('\n').length / 1024).toFixed(0)} KB`);
