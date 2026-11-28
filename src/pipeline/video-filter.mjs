// 视频标题过滤：在采集评论之前把不相关的视频挡掉。
//
// 为什么需要：抖音搜索对「减肥营 报名」这类词会返回娱乐/真人秀片段，
// 判定层再准也救不了——漏斗入口就错了。原版有 includeTitleKeywords /
// excludeTitleKeywords 两个配置，这里对齐。
//
// 规则：
//   - 包含词：视频标题必须命中至少一个（空 = 不限制）
//   - 排除词：命中任意一个即丢弃
//   - 都不区分大小写，支持逗号/顿号/换行/竖线分隔

/** 把 'a,b、c\nd|e' 解析成 ['a','b','c','d','e'] */
export function parseKeywordList(input) {
  if (Array.isArray(input)) {
    return input.map((x) => String(x).trim()).filter(Boolean);
  }
  return String(input || '')
    .split(/[,，、\n|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

const norm = (s) => String(s || '').toLowerCase();

/** 单条视频是否通过标题过滤。 */
export function titlePasses(title, { include = [], exclude = [] } = {}) {
  const t = norm(title);
  for (const w of exclude) {
    if (w && t.includes(norm(w))) return { pass: false, reason: 'exclude:' + w };
  }
  if (include.length) {
    const hit = include.find((w) => w && t.includes(norm(w)));
    if (!hit) return { pass: false, reason: 'no-include' };
    return { pass: true, reason: 'include:' + hit };
  }
  return { pass: true, reason: 'ok' };
}

/**
 * 过滤视频列表。
 * @param {Array<{id?:string,title?:string}>} videos
 * @returns {{kept:Array, dropped:Array<{video:object,reason:string}>, include:string[], exclude:string[]}}
 */
export function filterVideosByTitle(videos, { includeKeywords, excludeKeywords } = {}) {
  const include = parseKeywordList(includeKeywords);
  const exclude = parseKeywordList(excludeKeywords);
  const list = Array.isArray(videos) ? videos : [];
  const kept = [];
  const dropped = [];
  for (const v of list) {
    const r = titlePasses(v?.title, { include, exclude });
    if (r.pass) kept.push(v);
    else dropped.push({ video: v, reason: r.reason });
  }
  return { kept, dropped, include, exclude };
}

/** 丢掉属于被过滤视频的评论。 */
export function dropCommentsOfVideos(comments, keptVideoIds) {
  const keep = new Set((keptVideoIds || []).map(String));
  const list = Array.isArray(comments) ? comments : [];
  const out = [];
  let dropped = 0;
  for (const c of list) {
    if (keep.size && c?.videoId && !keep.has(String(c.videoId))) {
      dropped++;
      continue;
    }
    out.push(c);
  }
  return { kept: out, dropped };
}
