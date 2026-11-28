// 监控自动动作：命中意向评论后，自动关注 / 自动私信。
//
// 对齐原版 MonitorTasks 的自动化编排：监控到新评论 → 判定 → 命中就执行配置好的动作，
// 每个动作有独立配额，动作之间保持间隔，失败不拖垮整轮。
//
// 复用已有的 runFollowBatch / runOutreach：它们自带
//   - 已私信/已关注去重（alreadySent / alreadyDone）
//   - 风控熔断
//   - outreach_log 留痕
import { runFollowBatch, FollowClient } from './follow.mjs';
import { runOutreach, DmClient } from './touch.mjs';

/** 自动化配置的默认值与规整。 */
export function normalizeAutomation(input = {}) {
  const n = (v, d, min = 0, max = 1000) => {
    const x = Math.floor(Number(v));
    if (!Number.isFinite(x)) return d;
    return Math.min(max, Math.max(min, x));
  };
  return {
    autoFollow: input.autoFollow === true,
    autoDm: input.autoDm === true,
    followLimit: n(input.followLimit, 10, 1, 200),
    dmLimit: n(input.dmLimit, 10, 1, 200),
    dmTemplate: String(input.dmTemplate || '').trim(),
    delayMinMs: n(input.delayMinMs, 15_000, 1000, 600_000),
    delayMaxMs: n(input.delayMaxMs, 30_000, 1000, 600_000),
  };
}

/** 私信模板占位替换。 */
export function renderTemplate(template, { nickname, keyword }) {
  return String(template || '')
    .replace(/\{nickname\}/g, nickname || '')
    .replace(/\{keyword\}/g, keyword || '');
}

/**
 * 执行自动动作。
 *
 * @param {object} o
 * @param {object} o.db
 * @param {object} o.task            监控任务行（需要 keyword）
 * @param {Array}  o.targets         本轮命中且带 secUid 的目标 [{secUid, nickname, text, videoId}]
 * @param {object} [o.automation]     配置（normalizeAutomation 之后或原始对象）
 * @param {object} [o.followClient]   可注入（测试用）
 * @param {object} [o.dmClient]
 * @param {Function} [o.onProgress]
 */
export async function runMonitorAutomation({
  db,
  task,
  targets = [],
  automation,
  followClient,
  dmClient,
  onProgress = () => {},
}) {
  const auto = normalizeAutomation(automation || {});
  const result = {
    enabled: auto.autoFollow || auto.autoDm,
    targets: targets.length,
    follow: null,
    dm: null,
    errors: [],
  };

  if (!result.enabled) return result;

  // 只保留能触达的（有 secUid）
  const leads = targets
    .filter((t) => t && t.secUid)
    .map((t) => ({
      id: t.leadId || t.secUid,
      sec_uid: t.secUid,
      nickname: t.nickname,
      content: t.text || '',
      video_id: t.videoId || '',
    }));

  if (!leads.length) {
    result.skipped = targets.length;
    return result;
  }

  // 自动关注
  if (auto.autoFollow) {
    onProgress({ stage: 'automation', action: 'follow', total: Math.min(leads.length, auto.followLimit) });
    try {
      const summary = await runFollowBatch({
        db,
        leads,
        client: followClient || new FollowClient(),
        stage: 'click',
        dryRun: false,
        confirm: true,
        maxCount: auto.followLimit,
        minDelayMs: auto.delayMinMs,
        maxDelayMs: auto.delayMaxMs,
      });
      result.follow = {
        followed: summary.followed ?? summary.clicked ?? 0,
        skipped: summary.skipped ?? 0,
        failed: summary.failed ?? 0,
        stoppedReason: summary.stoppedReason || null,
      };
    } catch (err) {
      result.errors.push({ action: 'follow', message: err.message });
    }
  }

  // 自动私信
  if (auto.autoDm) {
    onProgress({ stage: 'automation', action: 'dm', total: Math.min(leads.length, auto.dmLimit) });
    try {
      const template =
        auto.dmTemplate ||
        '你好{nickname}，看到你在评论里问到{keyword}，我们这边有现成的方案，方便聊两句吗？';
      const summary = await runOutreach({
        db,
        leads,
        client: dmClient || new DmClient(),
        textTemplate: renderTemplate(template, { nickname: '{nickname}', keyword: task?.keyword || '' }),
        keyword: task?.keyword || '',
        stage: 'send',
        dryRun: false,
        confirm: true,
        maxCount: auto.dmLimit,
        minDelayMs: auto.delayMinMs,
        maxDelayMs: auto.delayMaxMs,
      });
      result.dm = {
        sent: summary.sent ?? 0,
        skipped: summary.skipped ?? 0,
        failed: summary.failed ?? 0,
        stoppedReason: summary.stoppedReason || null,
      };
    } catch (err) {
      result.errors.push({ action: 'dm', message: err.message });
    }
  }

  return result;
}
