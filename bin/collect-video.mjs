#!/usr/bin/env node
// 抓取指定抖音视频的「全部评论」（一级评论 + 二级回复），输出结构化 JSON。
//
// 用法：
//   node bin/collect-video.mjs <视频URL/短链/ID> [选项]
//
// 选项：
//   --port 9362      CDP 端口
//   --max 5000       一级评论上限
//   --count 20       每页条数
//   --no-replies     不抓二级回复
//   --reply-max 300  每条评论最多抓多少条回复
//   --pace 350       请求间隔(ms)
//   --out <路径>     输出 JSON 路径
//
// 技术路线：
//   复用已登录的浏览器会话（CDP），在**页面上下文**里请求
//   /aweme/v1/web/comment/list/ 与 /comment/list/reply/ 做游标分页。
//   这样既带着正确的 cookie / msToken / 同源头，也完全走页面自己的 JS 运行时，
//   不需要从 Node 侧伪造签名。与原版「接口 hook」同源，只是把被动拦截换成主动分页。

import { Cdp } from '../src/collect/cdp.mjs';
import { runPageOp } from '../src/collect/page-eval.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';

// ── 参数 ──
const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    if (k === 'no-replies') {
      flags.replies = 'false';
      continue;
    }
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    flags[k] = v;
  } else positional.push(a);
}
const input = positional[0];
if (!input) {
  console.error('用法: node bin/collect-video.mjs <视频URL/短链/ID> [--port 9362] [--max 5000] [--no-replies] [--out 路径]');
  process.exit(2);
}

const port = Number(flags.port || process.env.CDP_PORT || 9362);
const maxComments = Number(flags.max || 5000);
const pageCount = Number(flags.count || 20);
const wantReplies = flags.replies !== 'false';
const replyMax = Number(flags['reply-max'] || 300);
const pace = Number(flags.pace || 350);
const outArg = flags.out;

const t0 = Date.now();
const log = (...a) => console.log(...a);

// ── 视频 ID 解析 ──
const VIDEO_ID_RE = /(?:video|note)\/(\d{6,})|modal_id=(\d{6,})|item_ids=(\d{6,})/;
async function resolveVideoId(raw) {
  const s = String(raw).trim();
  if (/^\d{6,}$/.test(s)) return { id: s, via: 'digits' };
  const m = s.match(VIDEO_ID_RE);
  if (m) return { id: m[1] || m[2] || m[3], via: 'url' };
  if (/^https?:\/\/v\.douyin\.com\//i.test(s)) {
    let cur = s;
    for (let i = 0; i < 8; i++) {
      const hit = cur.match(VIDEO_ID_RE);
      if (hit) return { id: hit[1] || hit[2] || hit[3], via: 'short-link' };
      const resp = await fetch(cur, {
        redirect: 'manual',
        headers: {
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
        },
      }).catch(() => null);
      const loc = resp?.headers?.get('location');
      if (!loc) break;
      cur = new URL(loc, cur).toString();
    }
    const final = cur.match(VIDEO_ID_RE);
    if (final) return { id: final[1] || final[2] || final[3], via: 'short-link' };
    throw new Error(`短链未解析到视频 ID: ${cur.slice(0, 160)}`);
  }
  throw new Error(`无法识别的输入: ${s}`);
}

const resolved = await resolveVideoId(input);
const videoId = resolved.id;
const videoUrl = `https://www.douyin.com/video/${videoId}`;
log(`视频 ID: ${videoId}（来自 ${resolved.via}）`);

// ── 连接浏览器 + 打开详情页（取得同源上下文与登录态） ──
const cdp = await Cdp.attach(port, { url: videoUrl });
await cdp.send('Page.enable');
// 关键：后台标签页会被 Chromium 节流（定时器/网络挂起），必须把标签前台化
await cdp.send('Page.bringToFront').catch(() => {});
log(`已连接 CDP:${port}`);

await cdp.navigate(videoUrl);
await cdp.waitForLoad(45000);
await delay(4500);

const guard = await cdp.eval(`({ url: location.href, title: document.title })`);
if (/验证码|verify|captcha/i.test(`${guard.title} ${guard.url}`)) {
  throw new Error(`被反爬拦截：${guard.title} / ${guard.url}`);
}

let meta = (await runPageOp(cdp, 'videoMeta').catch(() => ({}))) || {};
log(`标题: ${meta.title || '(未取到)'}`);
log(`作者: ${meta.author || '-'}  发布: ${meta.publishTime || '-'}`);

// ── 页面内请求器（投影字段，避免回传几个 MB 的原始 JSON） ──
const apiCall = (kind, params) => `(async () => {
  const base = ${JSON.stringify('https://www.douyin.com/aweme/v1/web/comment/')} + ${JSON.stringify(kind)};
  const qs = new URLSearchParams(Object.assign({
    device_platform: 'webapp', aid: '6383', channel: 'channel_pc_web',
    item_type: '0', cut_version: '1', rcFT: '',
    version_code: '170400', version_name: '17.4.0',
    cookie_enabled: 'true', screen_width: '1440', screen_height: '900',
    browser_language: 'zh-CN', browser_platform: 'Win32',
    browser_name: 'Mozilla', browser_version: '5.0',
    os_name: 'Windows', os_version: '10', platform: 'PC'
  }, ${JSON.stringify(params)}));
  const url = base + '?' + qs.toString();
  try {
    // 页面内也设一层硬超时：万一张口不回答，不至于把整个采集挂死
    const ac = new AbortController();
    const killer = setTimeout(() => ac.abort(), 15000);
    const r = await fetch(url, { credentials: 'include', signal: ac.signal });
    const text = await r.text();
    clearTimeout(killer);
    let j = null;
    try { j = JSON.parse(text); } catch (e) { return { httpStatus: r.status, error: 'json_parse', head: text.slice(0, 160) }; }
    if (j.status_code !== 0 && j.status_code != null) {
      return { httpStatus: r.status, statusCode: j.status_code, statusMsg: j.status_msg || '', n: 0 };
    }
    const pick = (c) => {
      const u = c.user || {};
      return {
        cid: String(c.cid || ''),
        text: String(c.text || ''),
        diggCount: Number(c.digg_count || 0),
        replyCount: Number(c.reply_comment_total || 0),
        createTime: Number(c.create_time || 0),
        ipLocation: String(c.ip_label || ''),
        author: String(u.nickname || ''),
        secUid: String(u.sec_uid || ''),
        uid: String(u.uid || ''),
        uniqueId: String(u.unique_id || ''),
        isAuthor: !!c.is_author,
        isPinned: !!c.is_pinned,
        replyId: String(c.reply_id || ''),
        replyToReplyId: String(c.reply_to_reply_id || ''),
        level: Number(c.level || 1)
      };
    };
    return {
      httpStatus: r.status,
      statusCode: j.status_code ?? 0,
      total: typeof j.total === 'number' ? j.total : null,
      hasMore: j.has_more ?? j.hasMore ?? null,
      cursor: j.cursor ?? null,
      n: Array.isArray(j.comments) ? j.comments.length : 0,
      comments: (j.comments || []).map(pick)
    };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
})()`;

// ── 一级评论分页 ──
const top = new Map();
let apiTotal = null;
let cursor = 0;
let page = 0;
let hasMore = 1;
const pageLog = [];

while (hasMore && top.size < maxComments && page < 400) {
  const r = await cdp.eval(
    apiCall('list/', { aweme_id: videoId, cursor: String(cursor), count: String(pageCount) }),
    45000,
  );
  page += 1;
  if (r.error) {
    log(`  第 ${page} 页失败: ${r.error}`);
    break;
  }
  if (typeof r.total === 'number' && r.total > 0) apiTotal = r.total;
  pageLog.push({ page, cursor, n: r.n, hasMore: r.hasMore, total: r.total });
  for (const c of r.comments || []) if (c.cid && !top.has(c.cid)) top.set(c.cid, c);

  const next = r.cursor ?? cursor + pageCount;
  log(`  页 ${page}: 本页 ${r.n} 条，累计 ${top.size}/${apiTotal ?? '?'}（cursor ${cursor}→${next}，has_more=${r.hasMore}）`);
  hasMore = r.hasMore ? 1 : 0;
  if (r.n === 0) break;
  if (next === cursor) {
    log('  cursor 未推进，停止');
    break;
  }
  cursor = next;
  await delay(pace);
}

// 一级评论已完整，先落一次盘：万一回复阶段出问题，前面的数据不白跑
const checkpointPath = outArg
  ? path.resolve(outArg).replace(/\.json$/i, '.partial.json')
  : path.resolve('.data', 'collections', `${videoId}.partial.json`);
{
  const partial = {
    ok: true,
    stage: 'top-level-done',
    videoId,
    videoUrl,
    videoTitle: meta.title || '',
    video: { author: meta.author || '', publishTime: meta.publishTime || '', stats: meta.stats || {} },
    totalTopLevel: apiTotal,
    topLevelCollected: top.size,
    pages: pageLog,
    comments: [...top.values()],
  };
  await fs.mkdir(path.dirname(checkpointPath), { recursive: true });
  await fs.writeFile(checkpointPath, JSON.stringify(partial, null, 2), 'utf8');
}

// 置顶/排序：保持接口返回顺序即可（抖音按热度+时间混排），置顶标记单独留字段
const repliesByCid = new Map();
if (wantReplies) {
  const need = [...top.values()].filter((c) => (c.replyCount || 0) > 0);
  log(`\n抓取二级回复：${need.length} 条评论有回复（每条上限 ${replyMax}）`);
  let done = 0;
  let replyFails = 0;
  for (const c of need) {
    const got = [];
    let rCursor = 0;
    let rHasMore = 1;
    let guardPages = 0;
    while (rHasMore && got.length < replyMax && guardPages < 60) {
      guardPages += 1;
      // 单条失败不能中断整批：catch 后跳出本条，继续下一条
      const r = await cdp
        .eval(
          apiCall('list/reply/', {
            item_id: videoId,
            comment_id: c.cid,
            cursor: String(rCursor),
            count: String(pageCount),
            aweme_id: videoId,
          }),
          45000,
        )
        .catch((e) => ({ error: `eval:${e.message}` }));
      if (r.error || r.statusCode) {
        replyFails += 1;
        log(`  回复抓取失败 cid=${c.cid}: ${r.error || r.statusMsg}`);
        break;
      }
      for (const rc of r.comments || []) if (rc.cid && !got.some((x) => x.cid === rc.cid)) got.push(rc);
      const next = r.cursor ?? rCursor + pageCount;
      rHasMore = r.hasMore ? 1 : 0;
      if (!r.n) break;
      if (next === rCursor) break;
      rCursor = next;
      await delay(pace);
    }
    if (got.length) repliesByCid.set(c.cid, got.slice(0, replyMax));
    done += 1;
    if (done % 10 === 0)
      log(
        `  进度 ${done}/${need.length}，已收回复 ${[...repliesByCid.values()].reduce((a, b) => a + b.length, 0)} 条，失败 ${replyFails} 条`,
      );
  }
}

// ── 汇总 ──
const topArr = [...top.values()];
const replyList = [];
for (const [cid, list] of repliesByCid) {
  for (const r of list) {
    replyList.push({ ...r, parentCid: cid, depth: Math.max(1, (r.level || 1) - 1) });
  }
}

const all = [
  ...topArr.map((c) => ({ ...c, depth: 0, parentCid: '' })),
  ...replyList,
];

// 收尾再读一次元信息：首屏可能还没渲染出标题/作者
const metaLate = (await runPageOp(cdp, 'videoMeta').catch(() => null)) || {};
if (!meta.title && metaLate.title) meta = { ...meta, ...metaLate };
else meta = { ...meta, ...Object.fromEntries(Object.entries(metaLate).filter(([k, v]) => v && v !== '')) };

const result = {
  ok: true,
  source: 'douyin-web-api (via CDP page context)',
  videoId,
  videoUrl,
  resolvedVia: resolved.via,
  videoTitle: meta.title || '',
  video: {
    author: meta.author || '',
    publishTime: meta.publishTime || '',
    stats: meta.stats || {},
    pageUrl: meta.url || '',
  },
  totalTopLevel: apiTotal,
  topLevelCollected: topArr.length,
  repliesCollected: replyList.length,
  collected: all.length,
  parentsWithReplies: repliesByCid.size,
  pages: pageLog,
  collectedAt: new Date().toISOString(),
  elapsedMs: Date.now() - t0,
  comments: all,
};

const outPath = outArg
  ? path.resolve(outArg)
  : path.resolve('.data', 'collections', `${videoId}.json`);
await fs.mkdir(path.dirname(outPath), { recursive: true });
await fs.writeFile(outPath, JSON.stringify(result, null, 2), 'utf8');

log(
  `\n完成：一级 ${topArr.length}/${apiTotal ?? '?'}，二级回复 ${replyList.length}，合计 ${all.length} 条；耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`,
);
log(`输出: ${outPath}`);

cdp.close();
console.log(outPath);
