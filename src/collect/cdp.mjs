// 最小 CDP 客户端（只用 Node 内置 WebSocket，零依赖）。
//
// 为什么不用 Puppeteer：本机只需「导航 + 注入脚本 + 抓网络响应」三件小事，
// 直接说 CDP 协议更可控，也避免再装一个 Chromium。

import { setTimeout as delay } from 'node:timers/promises';

export class CdpError extends Error {}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.closed = false;
  }

  static async httpJson(port, path, method = 'GET') {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new CdpError(`CDP HTTP ${path} 返回非 JSON: ${text.slice(0, 200)}`);
    }
  }

  /**
   * 附着到一个 page target。
   * @param {number} port       DevTools 端口
   * @param {object} opts       { url: 期望打开/复用的页面 URL；match: 目标匹配函数 }
   */
  static async attach(port, { url, preferUrl } = {}) {
    let targets = await Cdp.httpJson(port, '/json/list');
    let page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);

    if (url) {
      // 没有可用页面就用 /json/new 开一个（新版需要 PUT）
      if (!page) {
        await Cdp.httpJson(port, `/json/new?${encodeURIComponent(url)}`, 'PUT');
        targets = await Cdp.httpJson(port, '/json/list');
        page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      }
    }
    if (!page) throw new CdpError('没有可用的 page target');
    if (preferUrl && !page.url.includes(preferUrl)) {
      const alt = targets.find((t) => t.type === 'page' && t.url.includes(preferUrl) && t.webSocketDebuggerUrl);
      if (alt) page = alt;
    }

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new CdpError('WebSocket 连接超时')), 15000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (e) => {
        clearTimeout(timer);
        reject(new CdpError(`WebSocket 连接失败: ${e?.message || 'error'}`));
      });
    });

    const cdp = new Cdp(ws);
    ws.addEventListener('message', (ev) => cdp._onMessage(ev.data));
    ws.addEventListener('close', () => {
      cdp.closed = true;
      for (const [, p] of cdp.pending) p.reject(new CdpError('CDP 连接已关闭'));
      cdp.pending.clear();
    });
    cdp.target = { id: page.id, url: page.url };
    return cdp;
  }

  _onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
    } catch {
      return;
    }
    if (msg.id != null) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new CdpError(`${msg.error.message || 'CDP 错误'} (code ${msg.error.code})`));
      else p.resolve(msg.result);
      return;
    }
    const list = this.handlers.get(msg.method);
    if (list) for (const h of [...list]) h(msg.params, msg.sessionId);
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
    return () => {
      const arr = this.handlers.get(method) || [];
      const i = arr.indexOf(handler);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new CdpError('CDP 连接已关闭'));
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpError(`${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.ws.send(payload);
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  /** 在页面里执行一段表达式，返回 byValue 结果。 */
  async eval(expression, opts = {}) {
    // 允许把第二参数直接写成超时毫秒数
    const { awaitPromise = true, timeoutMs = 30000 } = typeof opts === 'number' ? { timeoutMs: opts } : opts;
    const r = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise, userGesture: true },
      timeoutMs,
    );
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new CdpError(`页面脚本异常: ${d.exception?.description || d.text || 'unknown'}`);
    }
    return r.result?.value;
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
  }

  async waitForLoad(timeoutMs = 45000) {
    // 页面可能已经加载完，先看 readyState
    try {
      const state = await this.eval('document.readyState');
      if (state === 'complete') {
        await delay(1200);
        return true;
      }
    } catch {
      /* 导航中，忽略 */
    }
    return await new Promise((resolve) => {
      let done = false;
      const off = this.on('Page.loadEventFired', () => {
        if (done) return;
        done = true;
        off();
        resolve(true);
      });
      setTimeout(() => {
        if (done) return;
        done = true;
        off();
        resolve(false);
      }, timeoutMs);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

/** 轮询直到 predicate 对页面求值返回真，或超时。 */
export async function waitUntil(fn, predicate, { timeoutMs = 30000, intervalMs = 800 } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    try {
      last = await fn();
      if (predicate(last)) return last;
    } catch {
      /* 页面可能正在导航，继续等 */
    }
    await delay(intervalMs);
  }
  return last;
}
