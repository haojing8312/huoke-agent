// 原版 findSharePanelCopyLinkButton（douyinVideoSideActions.js:211-259）的打分逻辑，逐字移植。
//
// 原版在页面里同时做「收集 + 过滤 + 打分 + 排序」，这段被拆成两部分：
//   - 页面（page-script.mjs 的 copyLinkCandidates）：只负责按条件收集候选并给出几何信息
//   - 本模块：纯函数，负责过滤判定与打分排序（可单测）
// 这样打分公式只有一份实现，不会和页面里的副本漂移。

/** 原版写死的三个阈值。 */
export const COPY_LINK_MAX_TEXT_LEN = 24;
export const COPY_LINK_MIN_WIDTH = 24;
export const COPY_LINK_MIN_HEIGHT = 16;

const norm = (s) => String(s ?? '').replace(/\s+/g, '');

/**
 * 原版过滤条件：
 *   文案（innerText + aria-label，去空白）必须包含任一 label；
 *   命中 reject 正则则丢弃；文案长度 > 24 丢弃；
 *   矩形必须 ≥ 24×16。
 *
 * @param {{norm:string, w:number, h:number}} c
 * @param {string[]} labels
 * @param {RegExp|null} rejectRe
 */
export function acceptsCopyLinkCandidate(c, labels, rejectRe = null) {
  const n = norm(c?.norm);
  if (!n) return false;
  const wanted = (labels || []).map(norm).filter(Boolean);
  if (!wanted.length) return false;
  if (!wanted.some((t) => n.includes(t))) return false;
  if (rejectRe && rejectRe.test(n)) return false;
  if (n.length > COPY_LINK_MAX_TEXT_LEN) return false;
  if (!(Number(c.w) >= COPY_LINK_MIN_WIDTH && Number(c.h) >= COPY_LINK_MIN_HEIGHT)) return false;
  return true;
}

/**
 * 原版打分（第 243-251 行）：
 *   位置：top > vh*0.42 → 120；top > vh*0.28 → 40；否则 0
 *   完全相等：+80
 *   宽度 88~280：+30
 *   靠左（left < vw*0.55）：+20
 *   再加 min(width,180) * 0.15
 */
export function scoreCopyLinkCandidate(c, { viewportW = 1280, viewportH = 800 } = {}) {
  const vw = Number(viewportW) || 1280;
  const vh = Number(viewportH) || 800;
  const top = Number(c.top) || 0;
  const width = Number(c.w) || 0;

  const posScore = top > vh * 0.42 ? 120 : top > vh * 0.28 ? 40 : 0;
  const exactScore = c.exact ? 80 : 0;
  const widthScore = width >= 88 && width <= 280 ? 30 : 0;
  const leftScore = (Number(c.left) || 0) < vw * 0.55 ? 20 : 0;
  return posScore + exactScore + widthScore + leftScore + Math.min(width, 180) * 0.15;
}

/**
 * 过滤 + 打分 + 降序排序（对应原版 `scored.sort((a,b) => b.score - a.score)`）。
 * 返回带 score 的新数组，索引保留在 `index` 里便于回查。
 */
export function rankCopyLinkCandidates(candidates, { viewportW, viewportH, labels = [], rejectRe = null } = {}) {
  const opts = { viewportW, viewportH };
  return (candidates || [])
    .filter((c) => (labels.length ? acceptsCopyLinkCandidate(c, labels, rejectRe) : true))
    .map((c, index) => ({ ...c, index, score: scoreCopyLinkCandidate(c, opts) }))
    .sort((a, b) => b.score - a.score);
}
