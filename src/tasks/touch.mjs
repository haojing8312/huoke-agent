// 私信触达编排：限速、去重、重试、风控熔断、留痕。
//
// 设计原则（安全优先）：
//   1. 默认 dryRun；真正发送必须 confirm:true 且逐条显式放行。
//   2. 命中风控标志立即熔断整批（不是只跳过当前条）。
//   3. 同一线索成功过一次就不再打扰。
//   4. 条与条之间强制随机间隔，避免机器节奏。
import { logOutreach, alreadySent, ensureOutreachSchema } from '../store/outreach.mjs';

/** 调用 Electron 宿主发私信。 */
export class DmClient {
  constructor({ baseUrl = 'http://127.0.0.1:8791', timeoutMs = 180_000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
  }

  async status() {
    const r = await fetch(`${this.baseUrl}/status`);
    return r.json();
  }

  /**
   * @param {{secUid:string, nickname?:string, text?:string, stage?:'open'|'type'|'send', confirm?:boolean}} p
   */
  async send(p) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/dm`, {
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

const RISK_CODES = new Set(['RISK_DETECTED', 'RISK_AFTER_SEND']);
const RETRIABLE = new Set(['EDITOR_TIMEOUT', 'FOCUS_FAILED', 'TYPE_FAILED', 'SEND_UNCONFIRMED', 'CLI_ERROR']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (min, max) => Math.round(min + Math.random() * Math.max(0, max - min));

/**
 * 批量触达。
 *
 * @param {object} o
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {Array<{id?:string, sec_uid:string, nickname?:string}>} o.leads
 * @param {{send:Function}} o.client           DmClient 或测试替身
 * @param {string} o.textTemplate              支持 {nickname} 占位
 * @param {'open'|'type'|'send'} [o.stage]     默认 'send'；dryRun 时强制降级为 'type'
 * @param {boolean} [o.dryRun]                 默认 true
 * @param {boolean} [o.confirm]                dryRun=false 时必须为 true
 * @param {number} [o.minDelayMs]
 * @param {number} [o.maxDelayMs]
 * @param {number} [o.maxCount]
 * @param {number} [o.retries]
 * @param {Function} [o.onProgress]
 */
export async function runOutreach({
  db,
  leads = [],
  client,
  textTemplate = '你好，看到你在评论里问到{keyword}，我们这边有现成的方案，方便聊两句吗？',
  keyword = '',
  stage = 'send',
  dryRun = true,
  confirm = false,
  minDelayMs = 20_000,
  maxDelayMs = 45_000,
  maxCount = 20,
  retries = 1,
  onProgress = () => {},
}) {
  if (!client) throw new Error('client 必填');
  if (!dryRun && !confirm) {
    throw new Error('非 dryRun 模式必须传 confirm:true（防止误发真实用户）');
  }

  ensureOutreachSchema(db);

  // dryRun 一律不发送：最多输入到输入框
  const effectiveStage = dryRun ? (stage === 'open' ? 'open' : 'type') : stage;

  const summary = {
    mode: dryRun ? 'dryrun' : 'live',
    stage: effectiveStage,
    considered: 0,
    attempted: 0,
    sent: 0,
    typed: 0,
    opened: 0,
    skipped: 0,
    failed: 0,
    blocked: false,
    stoppedReason: null,
    results: [],
  };

  const queue = leads
    .filter((l) => l && l.sec_uid)
    .slice(0, maxCount);

  for (let idx = 0; idx < queue.length; idx++) {
    const lead = queue[idx];
    summary.considered++;

    if (alreadySent(db, { leadId: lead.id, secUid: lead.sec_uid })) {
      summary.skipped++;
      summary.results.push({ nickname: lead.nickname, secUid: lead.sec_uid, status: 'skipped', reason: '已触达过' });
      continue;
    }

    const text = textTemplate.replace(/\{nickname\}/g, lead.nickname || '').replace(/\{keyword\}/g, keyword);

    let attempt = 0;
    let last = null;
    while (attempt <= retries) {
      attempt++;
      summary.attempted++;
      onProgress({ stage: 'sending', nickname: lead.nickname, secUid: lead.sec_uid, attempt });

      last = await client.send({
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        text,
        stage: effectiveStage,
        confirm: confirm === true,
      });

      if (last.ok) break;
      if (RISK_CODES.has(last.code)) break;
      if (!RETRIABLE.has(last.code)) break;
      if (attempt <= retries) await sleep(3000);
    }

    // 风控 → 熔断整批
    if (last && RISK_CODES.has(last.code)) {
      summary.blocked = true;
      summary.stoppedReason = `风控中止：${last.code}（${summary.sent} 条已发出后停止）`;
      logOutreach(db, {
        leadId: lead.id,
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        text,
        status: 'blocked',
        code: last.code,
        reason: last.message,
        raw: last,
      });
      break;
    }

    if (last?.ok) {
      // dryRun 是不可逾越的安全边界：即使 client 谎报 sent，也只记 typed/opened。
      // 判定「是否输入了文本」只认宿主显式返回的 typed 字段，
      // 不能用 state.editorText —— 抖音会把 placeholder 渲染成真实文本。
      const status = dryRun
        ? last.typed
          ? 'typed'
          : 'opened'
        : last.sent
          ? 'sent'
          : last.typed
            ? 'typed'
            : 'opened';

      if (status === 'sent') summary.sent++;
      else if (status === 'typed') summary.typed++;
      else summary.opened++;

      logOutreach(db, {
        leadId: lead.id,
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        text,
        status,
        code: null,
        reason: null,
        raw: last,
      });
      summary.results.push({ nickname: lead.nickname, secUid: lead.sec_uid, status });

      // 只有真正发出、且后面还有待处理线索时才按人类节奏等待
      if (!dryRun && status === 'sent' && idx < queue.length - 1) {
        await sleep(jitter(minDelayMs, maxDelayMs));
      }
    } else {
      summary.failed++;
      logOutreach(db, {
        leadId: lead.id,
        secUid: lead.sec_uid,
        nickname: lead.nickname,
        text,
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
