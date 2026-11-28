// 采集器契约与两种实现。
//
// 契约：collect({ keyword, maxVideos, maxComments, onProgress }) → { videos, comments }
//   videos:   [{ id, title, author, url }]
//   comments: [{ videoId, videoTitle, author, text, secUid?, userId?, location? }]
//
// 这样管线可离线测试（FixtureCollector），真站联调时换 ElectronCollector，管线代码不变。

import http from 'node:http';
import https from 'node:https';

/** 离线夹具：从 JSON 文件或内置样例读取，用于测试与无网环境开发。 */
export class FixtureCollector {
  constructor(fixture) {
    this.fixture = fixture;
  }

  async collect({ maxVideos = 10, maxComments = 50 } = {}) {
    const videos = (this.fixture.videos || []).slice(0, maxVideos);
    const allowed = new Set(videos.map((v) => v.id));
    const comments = (this.fixture.comments || [])
      .filter((c) => allowed.size === 0 || allowed.has(c.videoId))
      .slice(0, maxComments);
    return { videos, comments, source: 'fixture' };
  }
}

/**
 * 真站采集器：由 Electron 宿主注入一个「页面执行器」。
 * pageRunner 负责打开搜索页、滚动、展开评论，返回结构化结果；
 * 具体 DOM 逻辑放在 src/collect/selectors.mjs，便于抖音改版时集中修改。
 */
export class ElectronCollector {
  constructor({ pageRunner }) {
    if (!pageRunner) throw new Error('ElectronCollector 需要 pageRunner');
    this.pageRunner = pageRunner;
  }

  async collect({ keyword, maxVideos = 20, maxComments = 200, onProgress } = {}) {
    if (!keyword) throw new Error('keyword 必填');
    return this.pageRunner({ keyword, maxVideos, maxComments, onProgress });
  }
}

/**
 * 长请求 POST：用 node:http 而不是 fetch。
 *
 * 为什么不用 fetch：undici 的 headersTimeout 默认 300 秒且不受 AbortSignal 控制，
 * 采集超过 5 分钟就会以 "fetch failed" 断开（实测 10 视频 306 秒踩中）。
 */
function postJsonLong(url, body, timeoutMs) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  const payload = Buffer.from(JSON.stringify(body || {}), 'utf8');

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };

    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': payload.length,
        },
        // 只约束「建连」，不看门响应耗时
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = { raw: text };
          }
          if (res.statusCode >= 200 && res.statusCode < 300) done(resolve, json);
          else {
            const err = new Error(
              json?.message || json?.error?.message || `宿主返回 HTTP ${res.statusCode}`,
            );
            err.status = res.statusCode;
            err.payload = json;
            done(reject, err);
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`采集请求超时（${Math.round(timeoutMs / 1000)} 秒）`));
    });
    req.on('error', (e) => done(reject, e));
    req.write(payload);
    req.end();
  });
}

/**
 * 通过本地控制接口调用 Electron 宿主采集（真站）。
 * 与管线解耦：管线只看到 collect() 契约。
 */
export class HttpCollector {
  constructor({ baseUrl = 'http://127.0.0.1:8791', timeoutMs = 900_000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
  }

  async status() {
    const r = await fetch(`${this.baseUrl}/status`);
    return r.json();
  }

  async openLogin() {
    const r = await fetch(`${this.baseUrl}/login/open`, { method: 'POST' });
    return r.json();
  }

  async collect({ keyword, maxVideos = 12, maxComments = 40, maxAgeDays = 0, maxCommentsPerVideo = 0, staySeconds = 0, includeTitleKeywords = '', excludeTitleKeywords = '' } = {}) {
    if (!keyword) throw new Error('keyword 必填');
    // 采集耗时随视频数线性增长（单视频停留 7~10 秒），给足余量
    const timeoutMs = Math.max(this.timeoutMs, 30 * 60 * 1000);
    const json = await postJsonLong(
      `${this.baseUrl}/collect`,
      { keyword, maxVideos, maxComments, maxAgeDays, maxCommentsPerVideo, staySeconds, includeTitleKeywords, excludeTitleKeywords },
      timeoutMs,
    );
    if (!json || json.ok === false) {
      const err = new Error(json?.message || '宿主采集失败');
      err.payload = json;
      throw err;
    }
    return { videos: json.videos || [], comments: json.comments || [] };

  }
}

/** 内置样例数据：一条明显高意向、一条无关。 */
export const SAMPLE_FIXTURE = {
  videos: [
    { id: 'v1001', title: '抖音小店起号实操：7 天破 0 单', author: '老王电商', url: 'https://www.douyin.com/video/v1001' },
    { id: 'v1002', title: '短视频剪辑基础教程', author: '剪辑阿May', url: 'https://www.douyin.com/video/v1002' },
  ],
  comments: [
    { videoId: 'v1001', videoTitle: '抖音小店起号实操：7 天破 0 单', author: '小王', text: '这个怎么卖？多少钱一套，求链接', secUid: 'SEC_1001', location: '杭州' },
    { videoId: 'v1001', videoTitle: '抖音小店起号实操：7 天破 0 单', author: '路人甲', text: '拍得挺好，已三连', secUid: 'SEC_1002' },
    { videoId: 'v1001', videoTitle: '抖音小店起号实操：7 天破 0 单', author: '做女装的李姐', text: '我在做女装，货源一直不稳，能带带我吗', secUid: 'SEC_1003', location: '广州' },
    { videoId: 'v1002', videoTitle: '短视频剪辑基础教程', author: '学生党', text: '老师用什么软件剪的', secUid: 'SEC_1004' },
  ],
};
