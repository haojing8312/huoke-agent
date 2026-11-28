// 评论时间范围过滤 —— 对齐原版「评论时间范围（默认 3 天）」。
//
// 原版每个视频只处理配置时间窗内的新评论；超出窗的直接不进入判定，
// 既省钱也避免把陈年评论当线索。
//
// 注意：解析不了的时间文本按「保留」处理（宁可多判一条，也不误杀）。
import { parseRelativeTime, withinMaxAge } from '../collect/relative-time.mjs';

/**
 * @param {Array<{time?:string}>} comments
 * @param {number} maxDays 0/负数 = 不限
 * @param {number} [now]
 * @returns {{kept:Array, dropped:number, unknown:number, maxDays:number}}
 */
export function filterCommentsByTime(comments, maxDays, now = Date.now()) {
  const days = Number(maxDays) || 0;
  const list = Array.isArray(comments) ? comments : [];
  if (days <= 0) return { kept: list, dropped: 0, unknown: 0, maxDays: 0 };

  const kept = [];
  let dropped = 0;
  let unknown = 0;
  for (const c of list) {
    const t = c?.time ?? c?.publishText ?? '';
    const parsed = parseRelativeTime(t, now);
    if (!parsed) {
      unknown++;
      kept.push(c);
      continue;
    }
    if (withinMaxAge(parsed.days, days)) kept.push(c);
    else dropped++;
  }
  return { kept, dropped, unknown, maxDays: days };
}

/**
 * 每个视频最多保留 N 条（对齐原版 maxCommentsPerVideo；0 = 不限）。
 * 保序：按传入顺序取前 N 条。
 * @param {Array<{videoId?:string}>} comments
 * @param {number} perVideo
 */
export function capPerVideo(comments, perVideo) {
  const cap = Number(perVideo) || 0;
  const list = Array.isArray(comments) ? comments : [];
  if (cap <= 0) return { kept: list, dropped: 0 };

  const count = new Map();
  const kept = [];
  let dropped = 0;
  for (const c of list) {
    const key = String(c?.videoId ?? '');
    const n = count.get(key) || 0;
    if (n >= cap) {
      dropped++;
      continue;
    }
    count.set(key, n + 1);
    kept.push(c);
  }
  return { kept, dropped };
}
