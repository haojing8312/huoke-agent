// HTTP 级测试的运行脚手架：
//   - 所有临时产物放在 E 盘工程目录的 .tmp/ 下（项目要求：测试与缓存不上其他盘）
//   - 用真实 bin/start.mjs 起网关，env 指向模拟宿主与模拟 AI CLI
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function makeTempDir(tag = 'case') {
  const dir = path.join(ROOT, '.tmp', `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function getJson(url, timeoutMs = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ac.signal });
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: r.status, json };
  } finally {
    clearTimeout(t);
  }
}

export async function postJson(url, body, timeoutMs = 30000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body || {}),
      signal: ac.signal,
    });
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: r.status, json };
  } finally {
    clearTimeout(t);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 起一个真实网关进程。
 * @param {object} o
 * @param {string} o.tempDir        临时目录（DB、AI 日志都在这里）
 * @param {string} o.hostUrl        模拟宿主地址
 * @param {object} [o.env]          额外环境变量
 */
export async function startGateway({ tempDir, hostUrl, env = {} }) {
  const fakeCli = path.join(ROOT, 'tools', 'testkit', 'fake-ai-cli.mjs');
  const child = spawn(process.execPath, ['bin/start.mjs'], {
    cwd: ROOT,
    windowsHide: true,
    env: {
      ...process.env,
      ...env,
      // 以下固定值放在最后：调用方/父环境都不能把离线网关改到真实后端或真实库。
      HUOKE_PORT: '0',
      HUOKE_HOST: '127.0.0.1',
      // E 盘 fsync 很慢（实测建表 3s+/次），测试库放内存；临时日志仍落 .tmp/
      HUOKE_DB: ':memory:',
      HUOKE_HOST_URL: hostUrl,
      // 离线网关固定走模拟 AI，否则父进程的 HUOKE_BACKEND=codex 会悄悄调用真实 codex
      HUOKE_BACKEND: 'codebuddy',
      HUOKE_CODEBUDDY_ENTRY: fakeCli,
      HUOKE_CODEX_ENTRY: fakeCli,
      HUOKE_AI_WORKDIR: path.join(tempDir, 'aiwork'),
      HUOKE_MONITOR_AUTORUN: '0',
      HUOKE_CACHE_TTL_MS: '1',
      FAKE_AI_LOG: path.join(tempDir, 'ai-calls.jsonl'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let out = '';
  child.stdout.on('data', (b) => {
    out += b.toString('utf8');
  });
  child.stderr.on('data', (b) => {
    out += b.toString('utf8');
  });

  const deadline = Date.now() + 30000;
  let url = null;
  while (Date.now() < deadline) {
    const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) {
      url = `http://127.0.0.1:${m[1]}`;
      break;
    }
    if (child.exitCode !== null) break;
    await sleep(200);
  }
  if (!url) {
    child.kill();
    throw new Error(`网关未能启动：\n${out.slice(-2000)}`);
  }

  // 等健康检查真正可用
  const healthDeadline = Date.now() + 15000;
  while (Date.now() < healthDeadline) {
    try {
      const h = await getJson(`${url}/health`, 2000);
      if (h.status === 200 && h.json?.ok) break;
    } catch {
      /* 继续等 */
    }
    await sleep(150);
  }

  return {
    url,
    child,
    output: () => out,
    async stop() {
      if (child.exitCode !== null) return;
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill();
        setTimeout(resolve, 3000).unref?.();
      });
    },
  };
}

export function readAiCalls(tempDir) {
  const file = path.join(tempDir, 'ai-calls.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** 轮询一次运行到终态。 */
export async function waitRun(baseUrl, runId, timeoutMs = 120000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const r = await getJson(`${baseUrl}/api/runs?id=${encodeURIComponent(runId)}`);
    last = r.json;
    if (last?.status && last.status !== 'running' && last.stage !== 'queued') return last;
    await sleep(800);
  }
  return last;
}
