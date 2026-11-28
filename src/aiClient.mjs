// 调本地 AI 网关的 HTTP 客户端。管线通过它与 AI 解耦：
// 测试里注入假实现，生产里指到 http://127.0.0.1:8790。
export class AiClient {
  constructor({ baseUrl = 'http://127.0.0.1:8790', timeoutMs = 240_000, backend } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
    this.backend = backend;
  }

  async #post(pathname, body) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}${pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(this.backend ? { ...body, backend: this.backend } : body),
        signal: ac.signal,
      });
      const json = await resp.json();
      if (!resp.ok) {
        const err = new Error(json?.error?.message || `HTTP ${resp.status}`);
        err.code = json?.error?.code;
        err.raw = json?.error?.raw;
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async health() {
    const resp = await fetch(`${this.baseUrl}/health`);
    return resp.json();
  }

  /** @returns {Promise<{isLead:boolean,intent:string,confidence:number,reason:string,suggestedReply?:string}>} */
  async judgeComment({ comment, videoTitle, keyword, business }) {
    const r = await this.#post('/api/ai/judge-comment', { comment, videoTitle, keyword, business });
    return r.data;
  }

  /** 批量判定：一次 10 条，返回与输入同序的 verdict 数组。 */
  async judgeCommentBatch({ items, business, keyword }) {
    const r = await this.#post('/api/ai/judge-comment-batch', { items, business, keyword });
    return Array.isArray(r.data?.results) ? r.data.results : [];
  }

  async scoreLead(payload) {
    const r = await this.#post('/api/ai/score-lead', payload);
    return r.data;
  }

  async dmReply(payload) {
    const r = await this.#post('/api/ai/dm-reply', payload);
    return r.data;
  }
}
