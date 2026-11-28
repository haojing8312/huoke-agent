// 养号互动时序：从原版 nurtureVideoEngageTasks.js 逐字移植的纯函数。
// 单独成模块，便于单元测试（宿主用动态 import 加载）。

/** 原版常量：计算「互动前该看多久」时用的 14 秒基准。 */
export const NURTURE_ENGAGE_AFTER_MS = 14_000;

/** 原版三种默认概率，各 10%。 */
export const NURTURE_ENGAGE_LIKE_PERCENT = 10;
export const NURTURE_ENGAGE_COLLECT_PERCENT = 10;
export const NURTURE_ENGAGE_SHARE_PERCENT = 10;

/**
 * 原版 resolveNurtureEngageAfterMs：互动前该看多久。
 *   durationMs > 12000 → max(1500, min(5500, durationMs - 14000))
 *   durationMs ≤ 12000 → min(1500, max(800,  durationMs - 14000))
 *   durationMs = 0     → min(5000, max(2000, floor(capMs * 0.2)))
 */
export function resolveNurtureEngageAfterMs(durationMs, capMs = 8000) {
  const d = Number(durationMs) || 0;
  const cap = Number(capMs) || 8000;
  if (d > 0) {
    if (d <= 12000) return Math.min(1500, Math.max(800, d - NURTURE_ENGAGE_AFTER_MS));
    return Math.max(1500, Math.min(5500, d - NURTURE_ENGAGE_AFTER_MS));
  }
  return Math.min(5000, Math.max(2000, Math.floor(cap * 0.2)));
}

/** 原版 rollPercent：100 必做、0 必不做、其余按概率。 */
export function rollPercent(pct) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  if (p >= 100) return true;
  if (p <= 0) return false;
  return Math.random() * 100 < p;
}

/** 闭区间随机整数（原版 randomDelay 的最小实现）。 */
export const rnd = (min, max) => Math.round(min + Math.random() * Math.max(0, max - min));
