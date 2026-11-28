import { runMonitorAutomation } from './monitor-automation.mjs';
// 监控任务：一轮 = 搜索关键词 → 抓评论 → 预筛 → AI 判定 → 命中入库。
//
// 与一次性采集的区别：
//   1. 有轮次（round）概念，可以反复跑同一任务
//   2. 命中按「用户」去重并持久化，跨轮次不重复告警（monitor_notified_keys）
//   3. 支持 filter_keywords 预筛，命中不了的关键评论不浪费 AI 调用
import {
  getMonitorTask,
  listMonitorTasks,
  nextRound,
  openCycle,
  closeCycle,
  upsertMatch,
  appendVideoComment,
  firstSeen,
  setMonitorStatus,
  matchStats,
} from '../store/monitor.mjs';

const LEAD_INTENTS = new Set(['high', 'medium']);

/** 预筛：返回命中的过滤词；filter 为空视为通过。 */
export function prefilter(text, filterKeywords = []) {
  if (!filterKeywords || !filterKeywords.length) return { pass: true, hits: [] };
  const t = String(text || '');
  const hits = filterKeywords.filter((k) => k && t.includes(k));
  return { pass: hits.length > 0, hits };
}

/**
 * 跑一轮监控。
 * @param {object} o
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {string} o.taskId
 * @param {{collect:Function}} o.collector
 * @param {Function} o.judge  ({comment, videoTitle, keyword}) => verdict
 * @param {Function} [o.onProgress]
 */
export async function runMonitorCycle({ db, taskId, collector, judge, automation, followClient, dmClient, onProgress = () => {} }) {
  const task = getMonitorTask(db, taskId);
  if (!task) throw new Error(`监控任务不存在: ${taskId}`);
  if (!collector) throw new Error('collector 必填');
  if (typeof judge !== 'function') throw new Error('judge 必填');
  if (task.max_rounds > 0 && nextRound(db, taskId) > task.max_rounds) {
    setMonitorStatus(db, taskId, 'finished');
    return { taskId, skipped: true, reason: `已达最大轮次 ${task.max_rounds}` };
  }

  const round = nextRound(db, taskId);
  const cycleId = openCycle(db, taskId, round);
  setMonitorStatus(db, taskId, 'running', { lastRunAt: Date.now() });

  const filterKeywords = String(task.filter_keywords || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const summary = {
    taskId,
    round,
    keyword: task.keyword,
    videos: 0,
    comments: 0,
    prefilteredOut: 0,
    judged: 0,
    matched: 0,
    newAlerts: 0,
    automation: null,
    errors: [],
  };

  // 本轮命中且能触达的目标（供自动动作使用）
  const automationTargets = [];

  try {
    onProgress({ stage: 'collect', round, keyword: task.keyword });
    const { videos = [], comments = [] } = await collector.collect({
      keyword: task.keyword,
      maxVideos: task.max_videos,
      maxComments: task.max_comments,
    });
    summary.videos = videos.length;
    summary.comments = comments.length;

    // 按视频聚合，便于把 videoId/title 一起留痕
    for (const c of comments) {
      try {
        // 1) 关键词预筛（省 AI 调用）
        const pre = prefilter(c.text, filterKeywords);
        if (!pre.pass) {
          summary.prefilteredOut++;
          appendVideoComment(db, {
            taskId,
            videoId: c.videoId,
            status: 'prefiltered',
            raw: { author: c.author, text: c.text, filterHits: pre.hits },
          });
          continue;
        }

        // 2) AI 判定
        onProgress({ stage: 'judge', round, author: c.author });
        const verdict = await judge({ comment: c.text, videoTitle: c.videoTitle || '', keyword: task.keyword });
        summary.judged++;

        const matched = !!(verdict.isLead && LEAD_INTENTS.has(verdict.intent));
        if (matched) {
          summary.matched++;
          if (c.secUid) {
            automationTargets.push({
              secUid: c.secUid,
              nickname: c.author,
              text: c.text,
              videoId: c.videoId,
            });
          }
        }

        // 3) 按用户去重写入命中
        const userKey = c.secUid || c.author || `anon:${(c.text || '').slice(0, 16)}`;
        const r = upsertMatch(db, {
          taskId,
          userKey,
          nickname: c.author,
          matched,
          raw: {
            verdict,
            comment: { text: c.text, time: c.time, ipLocation: c.ipLocation, videoId: c.videoId },
            filterHits: pre.hits,
            round,
          },
        });

        // 4) 只有「本轮新命中」才计为告警，避免跨轮次重复打扰
        if (matched && r.matched) {
          const key = `${taskId}|${userKey}|${c.text}`;
          if (firstSeen(db, key)) summary.newAlerts++;
        }

        // 5) 原始记录留痕
        appendVideoComment(db, {
          taskId,
          videoId: c.videoId,
          status: 'success',
          raw: { author: c.author, text: c.text, intent: verdict.intent, matched, round },
        });
      } catch (err) {
        summary.errors.push({ comment: String(c.text || '').slice(0, 60), message: err.message });
      }
    }

    // 自动动作：命中就按配置关注/私信（各自动作有独立配额与间隔）
    if (automationTargets.length) {
      try {
        const autoResult = await runMonitorAutomation({
          db,
          task,
          targets: automationTargets,
          automation,
          followClient,
          dmClient,
          onProgress: (e) => onProgress({ ...e, round }),
        });
        summary.automation = autoResult;
        if (autoResult?.errors?.length) {
          for (const e of autoResult.errors) summary.errors.push({ stage: 'automation', ...e });
        }
      } catch (err) {
        summary.errors.push({ stage: 'automation', message: err.message });
      }
    }

    const status = summary.errors.length ? 'done-partial' : 'done';
    const stats = matchStats(db, taskId);
    summary.matchedTotal = stats.matched;
    summary.status = status;

    closeCycle(db, cycleId, status, summary);
    setMonitorStatus(db, taskId, 'idle', { lastRunAt: Date.now() });
    onProgress({ stage: 'finished', round, summary });
    return summary;
  } catch (err) {
    summary.status = 'failed';
    summary.fatal = err.message;
    closeCycle(db, cycleId, 'failed', summary);
    setMonitorStatus(db, taskId, 'error', { lastRunAt: Date.now() });
    onProgress({ stage: 'failed', round, error: err.message });
    return summary;
  }
}

/** 找出到期待跑的监控任务。 */
export function dueMonitors(db, now = Date.now()) {
  return listMonitorTasks(db).filter((t) => {
    if (t.status === 'running' || t.status === 'finished' || t.status === 'paused') return false;
    if (!t.last_run_at) return t.status === 'idle' || t.status === 'auto';
    return now - t.last_run_at >= t.interval_ms;
  });
}
