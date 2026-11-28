// 配置与 CLI 解析。零依赖。
//
// 命名约定：
//   产品名 = 获客智能体
//   环境变量前缀 = HUOKE_ （新）；同时兼容旧的 ALISHAN_ 前缀，避免已有命令失效。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 产品显示名（界面、日志、文档统一用它）。 */
export const PRODUCT = '获客智能体';

const env = process.env;

/**
 * 读环境变量：HUOKE_<NAME> 优先，其次 ALISHAN_<NAME>（兼容旧配置），最后默认值。
 */
function e(name, dflt) {
  const nv = env[`HUOKE_${name}`];
  if (nv !== undefined && nv !== '') return nv;
  const ov = env[`ALISHAN_${name}`];
  if (ov !== undefined && ov !== '') return ov;
  return dflt;
}

function num(v, dflt) {
  // 注意：Number(null) === 0 且是有限数，所以必须先显式排除空值，
  // 否则「未配置」会被当成 0（端口变随机、超时变 0）。
  if (v === null || v === undefined || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

/**
 * 数据库文件路径。
 * 优先用显式配置；否则若已存在旧名 alishan.db 就继续用它（保住已有数据），
 * 新装则用 huoke.db。
 */
function resolveDbPath() {
  const explicit = e('DB', null);
  if (explicit) return explicit;
  const legacy = path.join(ROOT, '.data', 'alishan.db');
  try {
    if (fs.existsSync(legacy)) return legacy;
  } catch {
    /* 忽略 */
  }
  return path.join(ROOT, '.data', 'huoke.db');
}

export const config = {
  productName: PRODUCT,

  host: e('HOST', '127.0.0.1'),
  port: num(e('PORT', null), 8790),

  // 首选后端；可用 HUOKE_BACKEND=codex 切换
  backend: String(e('BACKEND', 'codebuddy')).toLowerCase(),

  // 单次 CLI 调用超时（codebuddy 实测 11~15s，留足余量）
  timeoutMs: num(e('AI_TIMEOUT_MS', null), 180_000),

  // 并发上限：避免同时拉起过多 CLI 进程
  concurrency: num(e('AI_CONCURRENCY', null), 2),

  // 结果缓存
  cacheTtlMs: num(e('CACHE_TTL_MS', null), 10 * 60_000),
  cacheMax: num(e('CACHE_MAX', null), 500),

  // CLI 工作目录（隔离 codebuddy 的记忆/会话文件，避免污染工程）
  workDir: e('AI_WORKDIR', path.join(ROOT, '.aiwork')),

  // SQLite 数据库文件
  dbPath: resolveDbPath(),

  // Electron 宿主控制接口（真站采集）
  hostUrl: e('HOST_URL', 'http://127.0.0.1:8791'),

  // 全局 npm 根（Windows 默认位置，可用 env 覆盖）
  npmGlobalRoot: e(
    'NPM_GLOBAL',
    path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm'),
  ),

  verbose: e('VERBOSE', '0') === '1',
};

export const BACKEND_ENTRIES = {
  codebuddy: {
    // 由 codebuddy.cmd 反解出的真实入口
    entryRel: path.join('node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'),
    extraCandidates: [() => path.join(env.LOCALAPPDATA || '', 'Programs', 'codebuddy', 'bin', 'codebuddy')],
  },
  codex: {
    entryRel: path.join('node_modules', '@openai', 'codex', 'bin', 'codex.js'),
    extraCandidates: [],
  },
};

/**
 * 候选的 npm 全局根（离线探测，不调用 npm）。
 * 覆盖：env 覆盖 → %APPDATA%\npm → PATH 中带 node_modules 的目录。
 * 之所以要扫 PATH：本机 npm 全局根被重定位到非默认位置（F:\...\node_gobal）。
 */
function candidateRoots() {
  const roots = new Set();
  const override = e('NPM_GLOBAL', null);
  if (override) roots.add(override);
  if (env.APPDATA) roots.add(path.join(env.APPDATA, 'npm'));

  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      if (!fs.existsSync(dir)) continue;
      if (fs.existsSync(path.join(dir, 'node_modules'))) roots.add(dir);
    } catch {
      /* 忽略不可读 PATH 项 */
    }
  }
  return [...roots];
}

/** 解析出 { node, entry } ；找不到返回 null。纯文件探测，不执行 CLI。 */
export function resolveBackend(name) {
  const spec = BACKEND_ENTRIES[name];
  if (!spec) return null;

  const upper = name.toUpperCase();
  // 支持 HUOKE_CODEBUDDY_ENTRY / ALISHAN_CODEBUDDY_ENTRY 两种写法
  const override = e(`${upper}_ENTRY`, null);
  const candidates = [override]
    .concat(candidateRoots().map((r) => path.join(r, spec.entryRel)))
    .concat(spec.extraCandidates.map((f) => f()).filter(Boolean))
    .filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return { node: process.execPath, entry: c, name };
      }
    } catch {
      /* 忽略不可读候选 */
    }
  }
  return null;
}

/** 供 doctor 显示，便于定位「为什么没找到」。 */
export function describeSearch(name) {
  const spec = BACKEND_ENTRIES[name];
  if (!spec) return { candidates: [] };
  return { candidates: candidateRoots().map((r) => path.join(r, spec.entryRel)) };
}

export function ensureWorkDir() {
  fs.mkdirSync(config.workDir, { recursive: true });
  return config.workDir;
}

export function otherBackend(name) {
  return name === 'codex' ? 'codebuddy' : 'codex';
}
