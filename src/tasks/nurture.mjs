// 养号编排：调宿主执行「浏览 + 概率点赞」，并把动作写进 self_warmup_events。
//
// 安全边界同其他对外动作：
//   默认 dryRun → 只浏览，不点赞（宿主返回 would-like 供预览）
//   stage=engage 必须 confirm:true
//   命中风控立即停止
import { recordWarmupEvent, alreadyActed, warmupStats } from '../store/nurture.mjs';
import { kvGet, kvSet } from '../store/repo.mjs';

// 原版 nurtureKeywordSearchTasks.js: NURTURE_SEARCH_KEYWORD_COOLDOWN_MS = 720000
// 同一个关键词 12 分钟内只跑一次，避免对同一批视频反复冲流量。
export const KEYWORD_COOLDOWN_MS = 720_000;
const cooldownKey = (kw) => `nurture:kw:${String(kw).trim()}`;

/** 返回剩余冷却毫秒；未在冷却期返回 0。 */
export function keywordCooldownRemaining(db, keyword, now = Date.now()) {
  if (!keyword) return 0;
  const last = kvGet(db, cooldownKey(keyword), 0);
  const elapsed = now - Number(last || 0);
  return elapsed >= KEYWORD_COOLDOWN_MS ? 0 : KEYWORD_COOLDOWN_MS - elapsed;
}

export function markKeywordUsed(db, keyword, now = Date.now()) {
  if (!keyword) return;
  kvSet(db, cooldownKey(keyword), now);
}

export class NurtureClient {
  constructor({ baseUrl = 'http://127.0.0.1:8791', timeoutMs = 600_000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
  }

  async nurture(p) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/nurture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(p),
        signal: ac.signal,
      });
      const json = await resp.json().catch(() => ({}));
      return { httpOk: resp.ok, ...json };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * 跑一次养号。
 * @param {object} o
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {{nurture:Function}} o.client
 * @param {string} [o.keyword]        有则走搜索，无则走推荐流
 * @param {number} [o.videos]         浏览几个视频
 * @param {number} [o.likePercent]    点赞概率（原版默认 10）
 * @param {boolean} [o.dryRun]        默认 true
 * @param {boolean} [o.confirm]       非 dryRun 时必须 true
 */
export async function runNurtureSession({
  db,
  client,
  keyword = '',
  videos = 3,
  likePercent = 10,
  collectPercent = 10,
  sharePercent = 10,
  dryRun = true,
  confirm = false,
  force = false,
  onProgress = () => {},
} = {}) {
  if (!client) throw new Error('client 必填');
  if (!dryRun && !confirm) throw new Error('非 dryRun 模式必须传 confirm:true（点赞是对真实创作者的动作）');
  if (!keyword) throw new Error('keyword 必填：电脑版抖音当前没有可用的推荐流，养号只能按关键词进行');

  // 关键词冷却（原版 12 分钟），force=true 可跳过
  if (keyword && !force) {
    const remain = keywordCooldownRemaining(db, keyword);
    if (remain > 0) {
      return {
        ok: false,
        code: 'KEYWORD_COOLDOWN',
        message: `关键词「${keyword}」还在冷却中，剩余 ${Math.ceil(remain / 60000)} 分钟（可用 force 跳过）`,
        cooldownMs: remain,
      };
    }
  }

  const taskId = `nurture_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const stage = dryRun ? 'browse' : 'engage';

  onProgress({ stage: 'start', taskId, keyword, videos, likePercent, collectPercent, sharePercent });
  const r = await client.nurture({
    keyword,
    videos,
    likePercent,
    collectPercent,
    sharePercent,
    stage,
    confirm: confirm === true,
  });

  if (!r.ok) {
    return {
      ok: false,
      taskId,
      mode: dryRun ? 'dryrun' : 'live',
      code: r.code ?? 'HOST_ERROR',
      message: r.message ?? '宿主执行失败',
      results: r.results ?? [],
    };
  }

  // 逐条落库：dry-run 也记录（would-* 便于回看决策）；一个视频可能产生多个动作
  let recorded = 0;
  let skippedRepeat = 0;
  const CONFIRM_KEY = { liked: 'likeConfirmed', collected: 'collectConfirmed' };
  for (const item of r.results || []) {
    if (!item.videoId) continue;
    const acts = item.actions || (item.action ? [item.action] : []);
    for (const act of acts) {
      const done = ['liked', 'collected', 'shared'].includes(act);
      if (done && alreadyActed(db, item.videoId, act)) {
        skippedRepeat++;
        continue;
      }
      const confirmedField = CONFIRM_KEY[act];
      const matched = done && (confirmedField ? item[confirmedField] === true : true);
      recordWarmupEvent(db, {
        taskId,
        videoId: item.videoId,
        action: act,
        author: item.author || '',
        matched,
        raw: item,
      });
      recorded++;
    }
  }

  const stats = warmupStats(db);
  if (keyword) markKeywordUsed(db, keyword); // 成功跑完才开始计冷却
  return {
    ok: true,
    taskId,
    mode: dryRun ? 'dryrun' : 'live',
    stage,
    keyword,
    likePercent: Number(r.likePercent ?? likePercent),
    collectPercent: Number(r.collectPercent ?? collectPercent),
    sharePercent: Number(r.sharePercent ?? sharePercent),
    considered: r.considered ?? (r.results || []).length,
    viewed: r.viewed ?? 0,
    liked: r.liked ?? 0,
    collected: r.collected ?? 0,
    shared: r.shared ?? 0,
    wouldLike: r.wouldLike ?? 0,
    wouldCollect: r.wouldCollect ?? 0,
    wouldShare: r.wouldShare ?? 0,
    recorded,
    skippedRepeat,
    statsAllTime: stats,
    results: r.results || [],
  };
}
