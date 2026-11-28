// 采集任务的默认配置 —— 数值对齐原版阿里山获客。
//
// 来源：原版 renderer 的默认配置函数 `Fp()`（index-CaANchlj.js:35896）
// 与监控配置 `D5()`（:41545）。这里只搬数值和语义，字段名保持本工程风格。
//
// 为什么要把默认值集中在这里：
//   1. 单一来源，UI / 管道 / 测试都从这里取，不会各写一份漂移
//   2. 原版改了默认值，只改这一个文件

/** 原版的数值默认值（逐项对齐）。 */
export const TASK_DEFAULTS = Object.freeze({
  // 频率控制
  videoMin: 50, // 「视频数量（每个入口/词）」下限
  videoMax: 60, // 上限
  stayMin: 7, // 「视频停留（秒）」下限
  stayMax: 10,
  intervalMin: 300, // 动作间隔（秒）
  intervalMax: 600,

  // 抓取范围
  maxCommentsPerVideo: 200, // 「每个视频只采集前 N 条评论」，0=不限，硬上限 2000
  commentTimeFilter: '3d', // 评论时间范围：all / 1d / 3d / 7d / custom
  commentTimeCustomValue: 3,
  commentTimeCustomUnit: 'day',

  // 视频发布时间（官方筛选 + 二次过滤）
  searchVideoTimeFilter: 'all', // all / 1d / 7d / 30d / 180d / custom
  searchVideoTimeCustomValue: 30,
  searchVideoTimeCustomUnit: 'day',

  // 视频标题过滤（空 = 不限制）
  includeTitleKeywords: '',
  excludeTitleKeywords: '',

  // 意向
  business: '', // 我方业务描述（空 = 不限定行业）
  commentIntentMatchMode: 'ai',
  intentionKeywords: '多少钱，怎么做，怎么联系',
  minIntentScore: 60,
});

/** 抓取上限的硬边界（原版 entityCommentScraper.js:604）。 */
export const MAX_COMMENTS_HARD_CAP = 2000;

const int = (v, dflt, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
};

/** 时间范围选项 → 天数（0 表示不限）。 */
const RANGE_DAYS = { '1d': 1, '3d': 3, '7d': 7, '30d': 30, '90d': 90, '180d': 180 };

/**
 * 把任意输入规整成完整的任务配置。
 * 规则：缺省取默认值；区间保证 min<=max；上限夹在 [0, 2000]。
 */
export function normalizeTaskConfig(input = {}) {
  const d = TASK_DEFAULTS;
  const num = (k) => (input[k] === undefined || input[k] === null ? undefined : input[k]);

  let videoMin = int(num('videoMin'), d.videoMin, 1, 5000);
  let videoMax = int(num('videoMax'), d.videoMax, 1, 5000);
  if (videoMin > videoMax) [videoMin, videoMax] = [videoMax, videoMin];

  let stayMin = int(num('stayMin'), d.stayMin, 1, 600);
  let stayMax = int(num('stayMax'), d.stayMax, 1, 600);
  if (stayMin > stayMax) [stayMin, stayMax] = [stayMax, stayMin];

  let intervalMin = int(num('intervalMin'), d.intervalMin, 0, 86400);
  let intervalMax = int(num('intervalMax'), d.intervalMax, 0, 86400);
  if (intervalMin > intervalMax) [intervalMin, intervalMax] = [intervalMax, intervalMin];

  const maxCommentsPerVideo = int(
    num('maxCommentsPerVideo'),
    d.maxCommentsPerVideo,
    0,
    MAX_COMMENTS_HARD_CAP,
  );

  const commentTimeFilter = String(num('commentTimeFilter') ?? d.commentTimeFilter);
  const searchVideoTimeFilter = String(num('searchVideoTimeFilter') ?? d.searchVideoTimeFilter);

  return {
    videoMin,
    videoMax,
    stayMin,
    stayMax,
    intervalMin,
    intervalMax,
    maxCommentsPerVideo,
    commentTimeFilter: commentTimeFilter === 'all' || RANGE_DAYS[commentTimeFilter] || commentTimeFilter === 'custom'
      ? commentTimeFilter
      : d.commentTimeFilter,
    commentTimeCustomValue: int(num('commentTimeCustomValue'), d.commentTimeCustomValue, 1, 3650),
    commentTimeCustomUnit: 'day',
    searchVideoTimeFilter:
      searchVideoTimeFilter === 'all' ||
      RANGE_DAYS[searchVideoTimeFilter] ||
      searchVideoTimeFilter === 'custom'
        ? searchVideoTimeFilter
        : d.searchVideoTimeFilter,
    searchVideoTimeCustomValue: int(num('searchVideoTimeCustomValue'), d.searchVideoTimeCustomValue, 1, 3650),
    searchVideoTimeCustomUnit: 'day',
    includeTitleKeywords: String(num('includeTitleKeywords') ?? d.includeTitleKeywords),
    excludeTitleKeywords: String(num('excludeTitleKeywords') ?? d.excludeTitleKeywords),
    business: String(num('business') ?? d.business),
    commentIntentMatchMode: ['ai', 'keyword', 'all'].includes(String(num('commentIntentMatchMode')))
      ? String(num('commentIntentMatchMode'))
      : d.commentIntentMatchMode,
    intentionKeywords: String(num('intentionKeywords') ?? d.intentionKeywords),
    minIntentScore: int(num('minIntentScore'), d.minIntentScore, 0, 100),
  };
}

/** 时间范围选项 → 天数；0 = 不限。 */
export function rangeToDays(filter, customValue = 3) {
  if (!filter || filter === 'all') return 0;
  if (filter === 'custom') return Math.max(1, Math.floor(Number(customValue) || 1));
  return RANGE_DAYS[filter] || 0;
}

/** 从 [min,max] 里随机取一个整数（原版随机区间语义）。 */
export function pickInRange(min, max, rng = Math.random) {
  const lo = Math.floor(Number(min) || 0);
  const hi = Math.floor(Number(max) || 0);
  if (hi <= lo) return lo;
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** 本次任务要抓几个视频（每个词）。 */
export function pickVideoCount(cfg, rng = Math.random) {
  return pickInRange(cfg.videoMin, cfg.videoMax, rng);
}

/** 每个视频停留多少秒。 */
export function pickStaySeconds(cfg, rng = Math.random) {
  return pickInRange(cfg.stayMin, cfg.stayMax, rng);
}

/** 评论时间范围（天），0 = 不限。 */
export function commentMaxAgeDays(cfg) {
  return rangeToDays(cfg.commentTimeFilter, cfg.commentTimeCustomValue);
}

/** 视频发布时间范围（天），0 = 不限。 */
export function videoMaxAgeDays(cfg) {
  return rangeToDays(cfg.searchVideoTimeFilter, cfg.searchVideoTimeCustomValue);
}
