// AI 后端适配器：把本地 CLI 包装成可并发的纯文本生成接口。
// 两个后端都经验证可用（见 DESIGN.md §5）：
//   codebuddy -p   → 11~15s，stdout 干净
//   codex exec -m  → 44s，需 -o 取末条消息（否则 stdout 带 header/footer）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, resolveBackend, ensureWorkDir } from './config.mjs';
import { log, latencySince } from './core.mjs';

const MAX_CAPTURE = 4 * 1024 * 1024;

/** 计时永不抛异常，保证收尾路径安全。 */
function safeMs(t0) {
  try {
    return latencySince(t0);
  } catch {
    return 0;
  }
}

export class CliError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'CliError';
    this.code = info.code ?? null;
    this.stderr = info.stderr ?? '';
    this.backend = info.backend ?? null;
    this.ms = info.ms ?? null;
    this.timedOut = info.timedOut ?? false;
  }
}

function killTree(pid) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    /* 进程可能已退出 */
  }
}

/**
 * 拉起一个 CLI 子进程，prompt 走 stdin（彻底避开引号/转义问题）。
 * @returns {Promise<{stdout:string, stderr:string, code:number, ms:number}>}
 */
function runProcess({ node, entry, args, input, timeoutMs, backend }) {
  return new Promise((resolve, reject) => {
    const t0 = process.hrtime.bigint();
    const child = spawn(node, [entry, ...args], {
      cwd: ensureWorkDir(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    child.stdout.on('data', (b) => {
      if (stdout.length < MAX_CAPTURE) stdout += b.toString('utf8');
    });
    child.stderr.on('data', (b) => {
      if (stderr.length < MAX_CAPTURE) stderr += b.toString('utf8');
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new CliError(`无法启动 ${backend}: ${err.message}`, { backend, ms: latencySince(t0) }));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      // 整个收尾过程都包在 try 里：任何异常都必须让 Promise 落地，
      // 否则调用方会永久挂起（曾因 BigInt 混算踩过这个坑）。
      try {
        if (timedOut) {
          reject(
            new CliError(`${backend} 超时（${timeoutMs}ms）`, {
              backend,
              timedOut: true,
              stderr: stderr.slice(-2000),
              ms: safeMs(t0),
            }),
          );
          return;
        }
        if (code !== 0) {
          reject(
            new CliError(`${backend} 退出码 ${code}`, {
              backend,
              code,
              stderr: stderr.slice(-4000),
              ms: safeMs(t0),
            }),
          );
          return;
        }
        resolve({ stdout, stderr, code, ms: safeMs(t0) });
      } catch (err) {
        reject(new CliError(`${backend} 收尾异常: ${err.message}`, { backend, ms: 0 }));
      }
    });

    try {
      child.stdin.write(input);
      child.stdin.end();
    } catch (err) {
      clearTimeout(timer);
      reject(new CliError(`写入 stdin 失败: ${err.message}`, { backend }));
    }
  });
}

/** 去掉 CLI 可能附带的分隔线/告警行，只保留正文。 */
function cleanText(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const noise = [
    /^\s*$/,
    /^warning:/i,
    /^codex$/i,
    /^tokens used$/i,
    /^[\d,]+\s*$/,
    /^-{3,}$/,
    /^\[stderr\]$/,
  ];
  const kept = lines.filter((l, i) => {
    if (i < 6 && noise.some((re) => re.test(l))) return false;
    if (i >= lines.length - 4 && noise.some((re) => re.test(l))) return false;
    return true;
  });
  return kept.join('\n').trim();
}

class CodebuddyBackend {
  constructor(loc) {
    this.name = 'codebuddy';
    this.loc = loc;
  }
  async run(prompt, { model, timeoutMs = config.timeoutMs } = {}) {
    const args = ['-p', '--output-format', 'text', '--no-session-persistence'];

    // 模型与思考强度：
    //   这类「判一条评论有没有购买意向」属于分类工作，不需要长思考，也不需要重模型。
    //   默认 deepseek-v4.1-flash + low，可用 HUOKE_MODEL / HUOKE_EFFORT 覆盖。
    //   effort=off 表示不传该参数（用 CLI 默认思考强度）。
    const useModel = model || process.env.HUOKE_MODEL || 'deepseek-v4.1-flash';
    if (useModel) args.push('--model', useModel);

    const effort = String(process.env.HUOKE_EFFORT ?? 'low').toLowerCase();
    if (effort && effort !== 'off') args.push('--effort', effort);

    const r = await runProcess({
      node: this.loc.node,
      entry: this.loc.entry,
      args,
      input: prompt,
      timeoutMs,
      backend: this.name,
    });
    const text = cleanText(r.stdout);
    if (!text) throw new CliError('codebuddy 返回空文本', { backend: this.name, stderr: r.stderr.slice(-2000) });
    return { text, ms: r.ms, backend: this.name, model: useModel || 'default', effort };
  }
}

class CodexBackend {
  constructor(loc) {
    this.name = 'codex';
    this.loc = loc;
  }
  async run(prompt, { model = 'gpt-5.6-sol', timeoutMs = config.timeoutMs } = {}) {
    const outFile = path.join(os.tmpdir(), `huoke-codex-${process.pid}-${Date.now()}.txt`);
    const args = ['exec', '-m', model, '--skip-git-repo-check', '-o', outFile, '-'];
    try {
      const r = await runProcess({
        node: this.loc.node,
        entry: this.loc.entry,
        args,
        input: prompt,
        timeoutMs,
        backend: this.name,
      });
      let text = '';
      try {
        text = fs.readFileSync(outFile, 'utf8').trim();
      } catch {
        text = cleanText(r.stdout);
      }
      if (!text) throw new CliError('codex 返回空文本', { backend: this.name, stderr: r.stderr.slice(-2000) });
      return { text, ms: r.ms, backend: this.name, model };
    } finally {
      try {
        fs.unlinkSync(outFile);
      } catch {
        /* 临时文件可能不存在 */
      }
    }
  }
}

const registry = new Map();

export function getBackend(name = config.backend) {
  if (registry.has(name)) return registry.get(name);
  const loc = resolveBackend(name);
  if (!loc) throw new CliError(`未找到 CLI: ${name}`, { backend: name });
  const inst = name === 'codex' ? new CodexBackend(loc) : new CodebuddyBackend(loc);
  registry.set(name, inst);
  log('debug', `后端就绪: ${name}`, { entry: loc.entry });
  return inst;
}

export function probeBackends() {
  const out = {};
  for (const n of ['codebuddy', 'codex']) {
    const loc = resolveBackend(n);
    out[n] = loc ? { available: true, entry: loc.entry } : { available: false };
  }
  return out;
}
