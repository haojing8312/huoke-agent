// 抖音卡片上「发布时间」的解析。
//
// 抖音搜索结果卡片显示的是相对时间：刚刚 / 3分钟前 / 5小时前 / 2天前 / 1周前 / 6月前 / 1年前。
// 原版的「视频发布时间」二次过滤就是按这个字段判断的（超出范围的视频自动跳过）。
// 这里把相对时间换算成「多少天前」，便于和 maxAgeDays 比较。
//
// 换算约定（保守取大，宁可多算天数也不误留陈旧内容）：
//   1 周 = 7 天，1 个月 = 30 天，1 年 = 365 天

const UNIT_DAYS = {
  秒: 1 / 86400,
  分钟: 1 / 1440,
  小时: 1 / 24,
  天: 1,
  周: 7,
  个月: 30,
  月: 30,
  年: 365,
};

/**
 * 解析相对时间文本。
 * @param {string} raw 例如 "6月前" / "1周前" / "3天前" / "刚刚" / "2026-05-23"
 * @returns {{raw:string, days:number}|null} 解析不了返回 null
 */
export function parseRelativeTime(raw, now = Date.now()) {
  const text = String(raw || '').trim();
  if (!text) return null;

  if (/^(刚刚|刚才|just now)$/i.test(text)) return { raw: text, days: 0 };

  // N秒/分钟/小时/天/周/月/年前
  const m = text.match(/^(\d+)\s*(秒|分钟|个小时|小时|天|周|个月|月|年)前$/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2] === '个小时' ? '小时' : m[2];
    const per = UNIT_DAYS[unit];
    if (per === undefined || !Number.isFinite(n)) return null;
    return { raw: text, days: n * per };
  }

  // 绝对日期：2026-05-23 或 2026/5/23
  const abs = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (abs) {
    const t = Date.UTC(Number(abs[1]), Number(abs[2]) - 1, Number(abs[3]));
    if (!Number.isFinite(t)) return null;
    return { raw: text, days: Math.max(0, (now - t) / 86400000) };
  }

  return null;
}

/**
 * 是否在时间范围内。
 * @param {number|null} days       多少天前（null = 解析失败）
 * @param {number} maxAgeDays      允许的最大天数；<=0 表示不限
 * @returns {boolean} 解析失败时按「保留」处理（宁可多抓，不误杀）
 */
export function withinMaxAge(days, maxAgeDays) {
  const max = Number(maxAgeDays) || 0;
  if (max <= 0) return true;
  if (days === null || days === undefined || !Number.isFinite(days)) return true;
  return days <= max;
}
