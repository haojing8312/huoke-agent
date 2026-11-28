// 关注编排：复用私信那套安全边界（默认 dry-run、强制 confirm、风控熔断、留痕）。
//
// 与私信的区别：
//   - 动作是「点关注」，不可撤回但危害低于私信
//   - 成功状态记 followed（不是 sent），走同一个 outreach_log 表，用 channel 区分
//   - 已经处于关注态时直接跳过，不点击
import { logOutreach, alreadyDone, ensureOutreachSchema } from '../store/outreach.mjs';

export class FollowClient {
  constructor({ baseUrl = 'http://127.0.0.1:8791', timeoutMs = 120_000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
  }

  /** @param {{secUid:string, stage?:'open'|'click', confirm?:boolean}} p */
  async follow(p) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/follow`, {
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

const RISK_CODES = new Set(['RISK_DETECTED']);
const RETRIABLE = new Set(['CLICK_FAILED', 'FOLLOW_UNCONFIRMED', 'PAGE_ERROR']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (min, max) => Math.round(min + Math.random() * Math.max(0, max - min));

/**
 * 批量关注。
 * @param {object} o
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {Array<{id?:string, sec_uid:string, nickname?:string}>} o.leads
 * @param {{follow:Function}} o.client
 * @param {'open'|'click'} [o.stage]
 * @param {boolean} [o.dryRun]   默认 true
 * @param {boolean} [o.confirm]  非 dryRun 时必须 true
 */
export async function runFollowBatch({
  db,
  leads = [],
  client,
  stage = 'click',
  dryRun = true,
  confirm = false,
  minDelayMs = 15_000,
  maxDelayMs = 35_000,
  maxCount = 20,
  retries = 1,
  onProgress = () => {},
}) {
  if (!client) throw new Error('client 必填');
  if (!dryRun && !confirm) throw new Error('非 dryRun 模式必须传 confirm:true（防止误关注真实用户）');

  ensureOutreachSchema(db);
  const effectiveStage = dryRun ? 'open' : stage;

  const summary = {
    mode: dryRun ? 'dryrun' : 'live',
    stage: effectiveStage,
    considered: 0,
    attempted: 0,
    followed: 0,
    alreadyFollowing: 0,
    canFollow: 0,
    skipped: 0,
    failed: 0,
    blocked: false,
    stoppedReason: null,
    results: [],
  };

  const queue = (leads || []).filter((l) => l && l.sec_uid).slice(0, maxCount);

  for (let idx = 0; idx < queue.length; idx++) {
    const lead = queue[idx];
    summary.considered++;

    if (alreadyDone(db, { leadId: lead.id, secUid: lead.sec_uid, channel: 'follow', okStatuses: ['followed'] })) {
      summary.skipped++;
      summary.results.push({ nickname: lead.nickname, secUid: lead.sec_uid, status: 'skipped', reason: '已关注过' });
      continue;
    }

    let attempt = 0;
    let last = null;
    while (attempt <= retries) {
      attempt++;
      summary.attempted++;
      onProgress({ stage: 'following', nickname: lead.nickname, secUid: lead.sec_uid, attempt });
      last = await client.follow({ secUid: lead.sec_uid, stage: effectiveStage, confirm: confirm === true });
      if (last.ok) break;
      if (RISK_CODES.has(last.code)) break;
      if (!RETRIABLE.has(last.code)) break;
      if (attempt <= retries) await sleep(2500);
    }

    if (last && RISK_CODES.has(last.code)) {
      summary.blocked = true;
      summary.stoppedReason = `风控中止：${last.code}`;
      logOutreach(db, {
        leadId: lead.id,
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        channel: 'follow',
        text: '(关注)',
        status: 'blocked',
        code: last.code,
        reason: last.message,
        raw: last,
      });
      break;
    }

    if (last?.ok) {
      let status;
      if (last.alreadyFollowing) {
        status = 'followed';
        summary.alreadyFollowing++;
      } else if (dryRun) {
        status = 'opened';
        summary.canFollow++;
      } else {
        status = 'followed';
        summary.followed++;
      }

      logOutreach(db, {
        leadId: lead.id,
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        channel: 'follow',
        text: '(关注)',
        status,
        raw: last,
      });
      summary.results.push({ nickname: lead.nickname, secUid: lead.sec_uid, status });

      if (!dryRun && status === 'followed' && idx < queue.length - 1) {
        await sleep(jitter(minDelayMs, maxDelayMs));
      }
    } else {
      summary.failed++;
      logOutreach(db, {
        leadId: lead.id,
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        channel: 'follow',
        text: '(关注)',
        status: 'failed',
        code: last?.code ?? 'UNKNOWN',
        reason: last?.message ?? '未知错误',
        raw: last,
      });
      summary.results.push({
        nickname: lead.nickname,
        secUid: lead.sec_uid,
        status: 'failed',
        code: last?.code,
        reason: last?.message,
      });
    }
  }

  return summary;
}
