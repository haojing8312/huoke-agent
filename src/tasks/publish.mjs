// 作品发布编排（薄层：真正的 DOM 逻辑在宿主与 page-script 里）。
//
// 安全边界与关注/私信一致，但多一道「素材未就绪拒绝提交」：
//   默认 dryRun → 只探测页面状态，绝不填写、绝不提交
//   submit 必须 confirm:true
//   uploadReady 为假时不允许提交（避免传半截视频就点发布）
export class PublishClient {
  constructor({ baseUrl = 'http://127.0.0.1:8791', timeoutMs = 180_000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
  }

  /** @param {{stage?:'open'|'fill'|'submit', title?:string, description?:string, confirm?:boolean}} p */
  async publish(p) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/publish`, {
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
 * 准备/提交一个作品。
 * @param {object} o
 * @param {{publish:Function}} o.client
 * @param {'open'|'fill'|'submit'} [o.stage]
 * @param {boolean} [o.dryRun]  默认 true（强制 stage 降级为 open）
 * @param {boolean} [o.confirm] 非 dryRun 且 stage=submit 时必需
 */
export async function preparePublish({
  client,
  stage = 'open',
  title,
  description,
  dryRun = true,
  confirm = false,
} = {}) {
  if (!client) throw new Error('client 必填');
  if (stage === 'submit' && !dryRun && !confirm) {
    throw new Error('stage=submit 且非 dryRun 时必须传 confirm:true（作品发布不可撤回）');
  }

  const effectiveStage = dryRun ? 'open' : stage;
  const payload = {
    stage: effectiveStage,
    confirm: confirm === true,
  };
  if (title) payload.title = title;
  if (description) payload.description = description;

  const r = await client.publish(payload);

  return {
    mode: dryRun ? 'dryrun' : 'live',
    stage: effectiveStage,
    ok: !!r.ok,
    code: r.code ?? null,
    message: r.message ?? null,
    probe: r.probe ?? null,
    filled: r.filled ?? null,
    receipt: r.receipt ?? null,
  };
}
