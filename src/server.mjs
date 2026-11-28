// 本地 AI 网关：OpenAI 兼容 + 获客域结构化端点。
// 零依赖，node:http 直接跑。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.mjs';
import { log, Gate, TtlCache, extractJson, validate, latencySince } from './core.mjs';
import { getBackend, probeBackends, CliError } from './backends.mjs';
import { PROMPTS, SCHEMAS } from './prompts.mjs';
import { openDb } from './store/db.mjs';
import * as repo from './store/repo.mjs';
import { runLeadgenTask } from './pipeline/index.mjs';
import { FixtureCollector, SAMPLE_FIXTURE, HttpCollector } from './pipeline/collector.mjs';
import {
  resolveCollectOptions,
  describeParamsCompleteness,
  snapshotForRerun,
  CollectOptionsError,
} from './pipeline/collect-options.mjs';
import { createAiJudge } from './judge/ai-judge.mjs';
import { runOutreach, DmClient } from './tasks/touch.mjs';
import {
  listPersonas,
  savePersona,
  deletePersona,
  ensureBuiltinPersonas,
  personaToBusiness,
} from './tasks/personas.mjs';
import { runFollowBatch, FollowClient } from './tasks/follow.mjs';
import { preparePublish, PublishClient } from './tasks/publish.mjs';
import { runNurtureSession, NurtureClient } from './tasks/nurture.mjs';
import { listWarmupEvents, warmupStats } from './store/nurture.mjs';
import { outreachStats, listOutreach } from './store/outreach.mjs';
import {
  createMonitorTask,
  setMonitorAutomation,
  getMonitorAutomation,
  getMonitorTask,
  listMonitorTasks,
  listMatches,
  listCycles,
  matchStats,
} from './store/monitor.mjs';
import { runMonitorCycle, dueMonitors } from './tasks/monitor.mjs';

const gate = new Gate(config.concurrency);
const cache = new TtlCache({ ttlMs: config.cacheTtlMs, max: config.cacheMax });
const stats = { requests: 0, errors: 0, cliCalls: 0, totalCliMs: 0, cacheHits: 0 };

function send(res, code, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error(`JSON 解析失败: ${e.message}`));
      }
    });
    req.on('error', reject);
  });
}

/** 模型偶尔会把结果包一层（{"result":{...}}）或换个键名，这里逐层试。 */
function pickCandidate(parsed, schema) {
  const tries = [parsed];
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const k of ['data', 'result', 'output', 'response']) {
      if (parsed[k] && typeof parsed[k] === 'object') tries.push(parsed[k]);
    }
    const keys = Object.keys(parsed);
    if (keys.length === 1 && parsed[keys[0]] && typeof parsed[keys[0]] === 'object') {
      tries.push(parsed[keys[0]]);
    }
  }
  for (const t of tries) {
    if (validate(t, schema).ok) return t;
  }
  return undefined;
}

/**
 * 统一执行：缓存 → 并发闸门 → CLI → JSON 抽取与校验 →（失败则纠错重试一次）。
 */
// 本地 CLI（codebuddy/codex）同时只允许一个调用在跑：
// 并行会把上游打爆（实测 502），原版也是批次串行提交的。
// 并发控制只在这里做一次；健康检查读这里的真实排队数。
let __aiChain = Promise.resolve();
const aiQueue = { active: 0, pending: 0 };
function serialized(fn) {
  aiQueue.pending++;
  const run = async () => {
    aiQueue.pending--;
    aiQueue.active++;
    try {
      return await fn();
    } finally {
      aiQueue.active--;
    }
  };
  const next = __aiChain.then(run, run);
  __aiChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function executeInner({ prompt, backendName, model, schema, timeoutMs, cacheable = true, attempts = 2 }) {
  const name = backendName || config.backend;
  const ck = cacheable ? TtlCache.key(name, model || '', prompt) : null;
  if (ck) {
    const hit = cache.get(ck);
    if (hit) {
      stats.cacheHits++;
      return { ...hit, cached: true };
    }
  }

  const backend = getBackend(name);
  const t0 = process.hrtime.bigint();
  let text = '';
  let lastErr = null;
  let out = null;

  for (let i = 0; i < attempts; i++) {
    const usePrompt =
      i === 0
        ? prompt
        : PROMPTS.repair({
            originalPrompt: prompt,
            previousText: String(text).slice(0, 1200),
            missing: lastErr ? lastErr.message : '输出不符合 JSON 骨架',
          });

    const result = await gate.run(() => backend.run(usePrompt, { model, timeoutMs }));
    text = result.text;

    if (!schema) {
      out = { text, backend: result.backend, model: result.model };
      break;
    }

    const parsed = extractJson(text);
    if (parsed === undefined) {
      lastErr = Object.assign(new Error('模型未返回可解析的 JSON'), {
        code: 'BAD_JSON',
        raw: String(text).slice(0, 800),
        backend: result.backend,
      });
      continue;
    }

    const candidate = pickCandidate(parsed, schema);
    if (candidate) {
      out = { text, json: candidate, backend: result.backend, model: result.model };
      break;
    }

    const v = validate(parsed, schema);
    lastErr = Object.assign(new Error(`JSON 不符合契约: ${v.errors.join('; ')}`), {
      code: 'SCHEMA_MISMATCH',
      raw: String(text).slice(0, 800),
      backend: result.backend,
    });
  }

  if (!out) throw lastErr;

  const wall = latencySince(t0);
  stats.cliCalls++;
  stats.totalCliMs += wall;
  out.ms = wall;
  if (ck) cache.set(ck, out);
  return out;
}

// ── 前端托管 ───────────────────────────────────────────────
// 优先用构建好的 React 界面（web/dist）；没构建过就回落到旧版单文件看板。
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(HERE, '..', 'web', 'dist');

let webIndexHtml = null;
let legacyHtml = null;

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function readWebIndex() {
  // 不缓存：前端重新构建后 hash 文件名会变，缓存住的 HTML 会一直指向旧 bundle
  const p = path.join(WEB_DIST, 'index.html');
  if (!fs.existsSync(p)) return null;
  webIndexHtml = fs.readFileSync(p, 'utf8');
  return webIndexHtml;
}

function readLegacy() {
  if (legacyHtml) return legacyHtml;
  try {
    legacyHtml = fs.readFileSync(path.join(HERE, 'ui', 'dashboard.html'), 'utf8');
  } catch {
    legacyHtml = '<h1 style="font-family:sans-serif;color:#fff;background:#0b1220;padding:40px">界面缺失：请先执行 cd web && npm run build</h1>';
  }
  return legacyHtml;
}

function sendHtml(res, html) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

/** 处理前端资源请求；返回 true 表示已处理。 */
function serveWeb(req, res, url) {
  if (req.method !== 'GET') return false;
  const p = url.pathname;

  if (p === '/legacy') {
    sendHtml(res, readLegacy());
    return true;
  }

  // 静态资源（构建产物）
  if (p.startsWith('/assets/') || /\.(js|mjs|css|svg|png|jpe?g|webp|ico|woff2?|map)$/i.test(p)) {
    const file = path.resolve(WEB_DIST, '.' + p);
    if (!file.startsWith(WEB_DIST)) {
      send(res, 403, { error: { message: 'forbidden' } });
      return true;
    }
    // 必须是已存在的普通文件：目录/设备文件一律 404，
    // 否则 createReadStream 会抛 EISDIR 把整个网关带崩。
    let st = null;
    try {
      st = fs.statSync(file);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      send(res, 404, { error: { message: 'not found: ' + p } });
      return true;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  // 页面：React 优先，其次旧版看板
  if (!p.startsWith('/api/') && !p.startsWith('/v1/') && p !== '/health') {
    sendHtml(res, readWebIndex() || readLegacy());
    return true;
  }

  return false;
}

const ROUTES = {
  // 界面（React 构建产物，回落旧版看板）
  'GET /': async (req, res) => {
    if (!serveWeb(req, res, new URL(req.url, 'http://local'))) send(res, 404, { error: { message: 'not found' } });
  },
  'GET /dashboard': async (req, res) => {
    if (!serveWeb(req, res, new URL(req.url, 'http://local'))) send(res, 404, { error: { message: 'not found' } });
  },
  'GET /legacy': async (req, res) => {
    serveWeb(req, res, new URL(req.url, 'http://local'));
  },

  'GET /health': async (req, res) => {
    const backends = probeBackends();
    send(res, 200, {
      ok: true,
      version: '0.1.0',
      defaultBackend: config.backend,
      backends,
      concurrency: config.concurrency,
      queue: { active: gate.active, pending: gate.pending },
      // 实际串行执行本地 CLI 的排队情况（并发度恒为 1）
      cliQueue: { ...aiQueue },
      cache: cache.stats,
      stats,
    });
  },

  'GET /v1/models': async (req, res) => {
    send(res, 200, {
      object: 'list',
      data: [
        { id: 'huoke-codebuddy', object: 'model', owned_by: 'local', backend: 'codebuddy' },
        { id: 'huoke-codex', object: 'model', owned_by: 'local', backend: 'codex' },
      ],
    });
  },

  // OpenAI 兼容：可直接把现有客户端指过来
  'POST /v1/chat/completions': async (req, res) => {
    const body = await readBody(req);
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages || !messages.length) return send(res, 400, { error: { message: 'messages 必填' } });

    const modelId = String(body.model || 'huoke-codebuddy');
    const backendName = modelId.includes('codex') ? 'codex' : 'codebuddy';

    const prompt = PROMPTS.chat({ messages });
    const r = await execute({ prompt, backendName, model: body.model_override });
    send(res, 200, {
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: modelId,
      choices: [{ index: 0, message: { role: 'assistant', content: r.text }, finish_reason: 'stop' }],
      usage: { backend: r.backend, latency_ms: r.ms, cached: !!r.cached },
    });
  },

  'POST /api/ai/judge-comment': async (req, res) => {
    const body = await readBody(req);
    if (!body.comment) return send(res, 400, { error: { message: 'comment 必填' } });
    const r = await execute({
      prompt: PROMPTS.commentIntent(body),
      schema: SCHEMAS.commentIntent,
      backendName: body.backend,
    });
    send(res, 200, { ok: true, data: r.json, meta: { backend: r.backend, ms: r.ms, cached: !!r.cached } });
  },

  // 批量判定（对齐原版 ai-intelligent-analyze-batch）：一次 10 条，返回 results 数组
  'POST /api/ai/judge-comment-batch': async (req, res) => {
    const body = await readBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) return send(res, 400, { error: { message: 'items 必填' } });
    const r = await execute({
      prompt: PROMPTS.commentIntentBatch({ items, keyword: body.keyword, business: body.business }),
      schema: SCHEMAS.commentIntentBatch,
      backendName: body.backend,
    });
    send(res, 200, { ok: true, data: r.json, meta: { backend: r.backend, ms: r.ms, cached: !!r.cached } });
  },

  'POST /api/ai/score-lead': async (req, res) => {
    const body = await readBody(req);
    const r = await execute({
      prompt: PROMPTS.leadScore(body),
      schema: SCHEMAS.leadScore,
      backendName: body.backend,
    });
    send(res, 200, { ok: true, data: r.json, meta: { backend: r.backend, ms: r.ms, cached: !!r.cached } });
  },

  'POST /api/ai/dm-reply': async (req, res) => {
    const body = await readBody(req);
    if (!body.incoming) return send(res, 400, { error: { message: 'incoming 必填' } });
    const r = await execute({
      prompt: PROMPTS.dmReply(body),
      schema: SCHEMAS.dmReply,
      backendName: body.backend,
    });
    send(res, 200, { ok: true, data: r.json, meta: { backend: r.backend, ms: r.ms, cached: !!r.cached } });
  },
};

// ─────────────── 垂直切片：任务、看板、线索 ───────────────

let dbInstance = null;
function getDb() {
  if (!dbInstance) dbInstance = openDb(config.dbPath);
  return dbInstance;
}

/**
 * 选出本次要操作的线索。
 * 界面里可以针对「单条线索」点私信/关注，所以支持 secUid / leadId 精确指定；
 * 都不传时退化为「最近 N 条」（CLI 批量场景）。
 */
function selectLeads(db, body = {}) {
  const limit = Number(body.limit) || 50;
  // 精确指定时窗口放大，避免目标线索不在最近 N 条里
  const windowSize = body.secUid || body.leadId ? Math.max(limit, 500) : limit;
  let rows = repo.listLeads(db, { limit: windowSize }).filter((l) => l.sec_uid);

  const secUid = String(body.secUid || '').trim();
  const leadId = String(body.leadId || '').trim();
  if (secUid) rows = rows.filter((l) => l.sec_uid === secUid);
  else if (leadId) rows = rows.filter((l) => l.id === leadId);
  return rows;
}

/** 一次异步运行的进度与结果（内存态；任务本身已落库）。 */
const runs = new Map();

/** 用本地 AI 网关内部的 execute() 做判定，避免自我 HTTP 调用。 */
/** business 优先；否则用 persona 还原业务上下文。 */
function resolveBusiness({ business, personaId, db }) {
  const explicit = String(business || '').trim();
  if (explicit) return explicit;
  if (!personaId) return '';
  try {
    const p = listPersonas(db).find((x) => x.id === personaId);
    return personaToBusiness(p);
  } catch {
    return '';
  }
}

/**
 * 采集入口的唯一启动路径：解析配置 → 生成快照 → 选采集器 → 绑定判定 → 后台执行。
 * HTTP 新建与重跑都走这里，保证两者看到的是同一套来源、地区与业务描述。
 */
function startCollection({ body = {}, rerunOfTaskId = null } = {}) {
  const db = getDb();
  let resolved;
  try {
    resolved = resolveCollectOptions(
      rerunOfTaskId ? snapshotForRerun(body, rerunOfTaskId) : body,
      { db, env: process.env },
    );
  } catch (err) {
    if (err instanceof CollectOptionsError) {
      const wrapped = new Error(err.message);
      wrapped.code = err.code;
      wrapped.userInput = true;
      throw wrapped;
    }
    throw err;
  }

  const { options, snapshot, completeness } = resolved;

  // 产品只有真站采集；fixture 仅显式指定时使用（CLI / 离线测试）
  const collector =
    options.source === 'fixture'
      ? new FixtureCollector(options.fixture || SAMPLE_FIXTURE)
      : new HttpCollector({ baseUrl: config.hostUrl });

  // 单条与批量绑定同一份业务描述与人设附加提示；旧实现只装配单条且不带业务描述
  const { judge, judgeBatch } = createAiJudge({
    business: options.business,
    personaPrompt: options.personaPrompt,
    execute,
  });

  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  runs.set(runId, {
    status: 'running',
    stage: 'queued',
    startedAt: Date.now(),
    source: options.source,
    keyword: options.keyword,
    rerunOfTaskId: options.rerunOfTaskId,
  });

  // 后台执行，不 await
  runLeadgenTask({
    db,
    keyword: options.keyword,
    collector,
    source: options.source,
    business: options.business,
    // 停止按钮：运行记录里的 abortRequested 由 /api/runs/cancel 置位
    shouldStop: () => runs.get(runId)?.abortRequested === true,
    judge,
    judgeBatch,
    // 本地 CLI 实际串行执行（execute 内部排队），并发度按 1 记录
    concurrency: Number(process.env.HUOKE_AI_CONCURRENCY) || 1,
    maxComments: options.maxComments,
    maxVideos: options.maxVideos,
    maxAgeDays: options.maxAgeDays,
    taskConfig: options.taskConfig,
    intentRules: options.intentRules,
    paramsSnapshot: snapshot,
    taskName: options.taskName,
    onProgress: (e) => {
      const cur = runs.get(runId) || {};
      const progress =
        e.stage === 'judging'
          ? {
              phase: 'judging',
              judged: e.judged,
              total: e.total,
              leads: e.leads,
              lastError: e.lastError ?? (cur.progress && cur.progress.lastError),
            }
          : cur.progress;
      runs.set(runId, { ...cur, stage: e.stage, summary: e.summary ?? cur.summary, progress });
    },
  })
    .then((summary) => {
      const cur = runs.get(runId) || {};
      // 尊重管道的最终状态：被用户停止要显示「已停止」，不能一律 done
      const status =
        summary?.status === 'cancelled' || summary?.cancelled
          ? 'cancelled'
          : summary?.status === 'failed'
            ? 'failed'
            : 'done';
      runs.set(runId, { ...cur, status, stage: 'finished', summary, endedAt: Date.now() });
    })
    .catch((err) => {
      const cur = runs.get(runId) || {};
      runs.set(runId, {
        ...cur,
        status: 'failed',
        stage: 'error',
        error: err.message,
        code: err.code ?? null,
        endedAt: Date.now(),
      });
    });

  return { runId, options, snapshot, completeness };
}

Object.assign(ROUTES, {
  'GET /api/dashboard': async (req, res) => {
    send(res, 200, { ok: true, data: repo.dashboardStats(getDb()) });
  },

  'GET /api/leads': async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
    const onlyHigh = url.searchParams.get('high') === '1';
    send(res, 200, { ok: true, data: repo.listLeads(getDb(), { limit, onlyHighIntention: onlyHigh }) });
  },

  'GET /api/comments': async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const taskId = url.searchParams.get('taskId') || undefined;
    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 500);
    send(res, 200, { ok: true, data: repo.listCommentJudgements(getDb(), { taskId, limit }) });
  },

  'GET /api/outreach': async (req, res) => {
    const db = getDb();
    send(res, 200, { ok: true, stats: outreachStats(db), recent: listOutreach(db, { limit: 30 }) });
  },

  // 私信触达：默认真实发送（只有内部显式传 dryRun:true 才演练）。
  'POST /api/outreach': async (req, res) => {
    const body = await readBody(req);
    const db = getDb();

    const leadRows = selectLeads(db, body);
    if (!leadRows.length) {
      return send(res, 400, { error: { message: '库中没有带 sec_uid 的线索，先跑一次采集任务' } });
    }

    const summary = await runOutreach({
      db,
      leads: leadRows,
      client: new DmClient({ baseUrl: config.hostUrl }),
      textTemplate: body.textTemplate,
      keyword: body.keyword || '',
      stage: body.stage || 'open', // 默认只开到会话，最保守
      dryRun: body.dryRun === true,
      confirm: body.dryRun === true ? true : body.confirm !== false,
      maxCount: Number(body.maxCount) || 1,
      minDelayMs: Number(body.minDelayMs) || 20_000,
      maxDelayMs: Number(body.maxDelayMs) || 45_000,
    });

    send(res, 200, { ok: true, summary });
  },

  // ───────── 任务管理（历史 / 重跑 / 停止）─────────

  'GET /api/tasks/list': async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const limit = Math.min(Number(u.searchParams.get('limit')) || 50, 200);
    const rows = repo.listTasks(getDb(), { limit }).map((r) => ({
      ...r,
      // 旧记录没有带版本的快照：把缺项如实标出来，避免重跑时误以为是原配置
      paramsCompleteness: describeParamsCompleteness(r.params),
    }));
    send(res, 200, { ok: true, data: rows });
  },

  // 用同一个任务的参数再跑一次（读取已保存快照；body.start=true 时直接启动）
  'POST /api/tasks/rerun': async (req, res) => {
    const body = await readBody(req);
    const id = String(body.id || '');
    const params = repo.getTaskParams(getDb(), id);
    if (!params) {
      return send(res, 400, { error: { message: '这个任务没有保存参数，无法重跑' } });
    }
    const completeness = describeParamsCompleteness(params);
    const rerunParams = snapshotForRerun(params, id);

    if (body.start === true) {
      try {
        const started = startCollection({ body: rerunParams, rerunOfTaskId: id });
        return send(res, 202, {
          ok: true,
          runId: started.runId,
          keyword: started.options.keyword,
          source: started.options.source,
          params: rerunParams,
          paramsCompleteness: completeness,
        });
      } catch (err) {
        return send(res, 400, {
          error: { message: err.message, code: err.code || 'BAD_REQUEST' },
        });
      }
    }

    // 兼容旧前端：返回参数，由调用方再提交（rerunOfTaskId 让新执行能追溯来源）
    send(res, 200, { ok: true, params: rerunParams, paramsCompleteness: completeness });
  },

  // 停止一个正在跑的运行
  'POST /api/runs/cancel': async (req, res) => {
    const body = await readBody(req);
    const runId = String(body.runId || '');
    const cur = runs.get(runId);
    if (!cur) return send(res, 404, { error: { message: '未知 runId: ' + runId } });
    if (cur.status !== 'running') {
      return send(res, 400, { error: { message: '该运行已结束（' + cur.status + '）' } });
    }
    runs.set(runId, { ...cur, abortRequested: true, stage: 'stopping' });
    send(res, 200, { ok: true, runId, message: '已请求停止，会在当前批次结束后退出' });
  },

  // ───────── 智能体（persona）─────────

  'GET /api/personas': async (req, res) => {
    const db = getDb();
    ensureBuiltinPersonas(db);
    send(res, 200, { ok: true, data: repo.listTasks ? listPersonas(db) : listPersonas(db) });
  },

  'POST /api/personas': async (req, res) => {
    const body = await readBody(req);
    const row = savePersona(getDb(), body);
    send(res, 200, { ok: true, data: row });
  },

  'DELETE /api/personas': async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const id = String(u.searchParams.get('id') || '');
    if (!id) return send(res, 400, { error: { message: 'id 必填' } });
    const okDel = deletePersona(getDb(), id);
    send(res, okDel ? 200 : 404, { ok: okDel });
  },

  // ───────── 话术模板 ─────────

  'GET /api/dm-templates': async (req, res) => {
    send(res, 200, { ok: true, data: repo.listDmTemplates(getDb()) });
  },

  'POST /api/dm-templates': async (req, res) => {
    const body = await readBody(req);
    if (!String(body.text || '').trim()) {
      return send(res, 400, { error: { message: 'text 必填' } });
    }
    const row = repo.saveDmTemplate(getDb(), {
      id: body.id,
      name: body.name,
      text: body.text,
    });
    send(res, 200, { ok: true, data: row });
  },

  'DELETE /api/dm-templates': async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const id = String(u.searchParams.get('id') || '');
    if (!id) return send(res, 400, { error: { message: 'id 必填' } });
    const okDel = repo.deleteDmTemplate(getDb(), id);
    send(res, okDel ? 200 : 404, { ok: okDel });
  },

  // ───────── 线索详情 ─────────

  'GET /api/leads/detail': async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const id = String(u.searchParams.get('id') || '');
    if (!id) return send(res, 400, { error: { message: 'id 必填' } });
    const detail = repo.getLeadDetail(getDb(), id);
    if (!detail) return send(res, 404, { error: { message: '线索不存在' } });
    send(res, 200, { ok: true, data: detail });
  },

  // ───────── 批量私信队列（后台跑，带进度）─────────

  'POST /api/outreach/queue': async (req, res) => {
    const body = await readBody(req);
    const db = getDb();

    let leads = [];
    if (Array.isArray(body.leadIds) && body.leadIds.length) {
      leads = body.leadIds.map((id) => repo.getLeadDetail(db, id)?.lead).filter(Boolean);
    } else {
      leads = selectLeads(db, {
        limit: Number(body.limit) || 20,
        onlyHighIntention: body.onlyHigh === true,
      });
    }
    leads = leads.filter((l) => l && l.sec_uid);

    if (!leads.length) {
      return send(res, 400, { error: { message: '没有可发送的线索（需要带 sec_uid）' } });
    }

    const maxCount = Math.min(Number(body.maxCount) || leads.length, leads.length);
    const selected = leads.slice(0, maxCount);

    let text = String(body.text || body.textTemplate || '').trim();
    if (!text && body.templateId) {
      const tpl = repo.listDmTemplates(db).find((t) => t.id === body.templateId);
      if (tpl) text = tpl.text;
    }

    const runId = 'dm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    runs.set(runId, {
      runId,
      kind: 'dm-queue',
      status: 'running',
      stage: 'sending',
      keyword: '',
      startedAt: Date.now(),
      progress: { phase: 'dm', done: 0, total: selected.length, ok: 0, fail: 0 },
    });

    (async () => {
      try {
        const summary = await runOutreach({
          db,
          leads: selected,
          client: new DmClient({ baseUrl: config.hostUrl }),
          textTemplate: text || undefined,
          keyword: body.keyword || '',
          stage: 'send',
          dryRun: body.dryRun === true,
          confirm: body.dryRun === true ? true : body.confirm !== false,
          maxCount: selected.length,
          minDelayMs: Number(body.minDelayMs) || 8000,
          maxDelayMs: Number(body.maxDelayMs) || 15000,
          onProgress: (p) => {
            const cur = runs.get(runId) || {};
            runs.set(runId, {
              ...cur,
              stage: 'sending',
              progress: {
                phase: 'dm',
                done: p.done ?? p.index ?? cur.progress?.done ?? 0,
                total: selected.length,
                ok: p.ok ?? cur.progress?.ok ?? 0,
                fail: p.fail ?? cur.progress?.fail ?? 0,
              },
            });
          },
        });
        const cur = runs.get(runId) || {};
        runs.set(runId, {
          ...cur,
          kind: 'dm-queue',
          status: 'done',
          stage: 'finished',
          summary,
          progress: {
            phase: 'dm',
            done: selected.length,
            total: selected.length,
            ok: summary?.sent ?? summary?.ok ?? cur.progress?.ok ?? 0,
            fail: summary?.failed ?? cur.progress?.fail ?? 0,
          },
        });
      } catch (err) {
        const cur = runs.get(runId) || {};
        runs.set(runId, {
          ...cur,
          status: 'failed',
          stage: 'finished',
          error: err.message,
        });
      }
    })();

    send(res, 202, { ok: true, runId, total: selected.length });
  },

  // ───────── 监控任务 ─────────

  'GET /api/monitors': async (req, res) => {
    send(res, 200, { ok: true, data: listMonitorTasks(getDb()) });
  },

  'GET /api/monitors/detail': async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const id = url.searchParams.get('id');
    if (!id) return send(res, 400, { error: { message: 'id 必填' } });
    const db = getDb();
    const task = getMonitorTask(db, id);
    if (!task) return send(res, 404, { error: { message: `监控任务不存在: ${id}` } });
    send(res, 200, {
      ok: true,
      task,
      stats: matchStats(db, id),
      matches: listMatches(db, id, { limit: 100 }),
      cycles: listCycles(db, id, 20),
    });
  },

  'POST /api/monitors': async (req, res) => {
    const body = await readBody(req);
    const keyword = String(body.keyword || '').trim();
    if (!keyword) return send(res, 400, { error: { message: 'keyword 必填' } });
    const id = createMonitorTask(getDb(), {
      keyword,
      name: body.name,
      filterKeywords: body.filterKeywords,
      intervalMs: body.intervalMs,
      maxRounds: body.maxRounds,
      maxVideos: body.maxVideos,
      maxComments: body.maxComments,
    });
    // 自动动作配置（关注/私信 + 配额 + 模板）
    if (body.automation) setMonitorAutomation(getDb(), id, body.automation);
    send(res, 201, { ok: true, id, keyword, automation: body.automation || null });
  },

  // 跑一轮。异步执行：采集 + 逐条 AI 判定是分钟级操作。
  'POST /api/monitors/run': async (req, res) => {
    const body = await readBody(req);
    const id = String(body.id || '');
    const db = getDb();
    if (!getMonitorTask(db, id)) return send(res, 404, { error: { message: `监控任务不存在: ${id}` } });

    const collector = body.source === 'electron' ? new HttpCollector({ baseUrl: config.hostUrl }) : new FixtureCollector(SAMPLE_FIXTURE);
    const runId = `mon_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    runs.set(runId, { kind: 'monitor', monitorId: id, status: 'running', stage: 'queued', startedAt: Date.now() });

    // 监控仍用关键词预筛 + 逐条判定；旧入口传入但从未被消费的 judgeBatch 已移除
    const { judge } = createAiJudge({
      business: resolveBusiness({
        business: (body.taskConfig || {}).business || process.env.HUOKE_BUSINESS,
        personaId: (body.taskConfig || {}).personaId,
        db,
      }),
      execute,
    });

    runMonitorCycle({
      db,
      taskId: id,
      collector,
      judge,
      automation: getMonitorAutomation(getDb(), id),
      followClient: new FollowClient({ baseUrl: config.hostUrl }),
      dmClient: new DmClient({ baseUrl: config.hostUrl }),
      onProgress: (e) => {
        const cur = runs.get(runId) || {};
        runs.set(runId, { ...cur, stage: e.stage, round: e.round ?? cur.round });
      },
    })
      .then((summary) => runs.set(runId, { kind: 'monitor', monitorId: id, status: summary.status === 'failed' ? 'failed' : 'done', stage: 'finished', summary, endedAt: Date.now() }))
      .catch((err) => runs.set(runId, { kind: 'monitor', monitorId: id, status: 'failed', stage: 'error', error: err.message, endedAt: Date.now() }));

    send(res, 202, { ok: true, runId, monitorId: id });
  },

  // 关注：默认真实点击（只有内部显式传 dryRun:true 才只探测）。
  'POST /api/follow': async (req, res) => {
    const body = await readBody(req);
    const db = getDb();

    const leadRows = selectLeads(db, body);
    if (!leadRows.length) {
      return send(res, 400, { error: { message: '库中没有带 sec_uid 的线索，先跑一次采集任务' } });
    }

    const summary = await runFollowBatch({
      db,
      leads: leadRows,
      client: new FollowClient({ baseUrl: config.hostUrl }),
      stage: body.stage || 'open',
      dryRun: body.dryRun === true,
      confirm: body.dryRun === true ? true : body.confirm !== false,
      maxCount: Number(body.maxCount) || 1,
      minDelayMs: Number(body.minDelayMs) || 15_000,
      maxDelayMs: Number(body.maxDelayMs) || 35_000,
    });

    send(res, 200, { ok: true, summary });
  },

  // 作品发布：按 stage 执行真实动作。
  'POST /api/publish': async (req, res) => {
    const body = await readBody(req);
    const result = await preparePublish({
      client: new PublishClient({ baseUrl: config.hostUrl }),
      stage: body.stage || 'open',
      title: body.title,
      description: body.description,
      dryRun: body.dryRun === true,
      confirm: body.dryRun === true ? true : body.confirm !== false,
    });
    send(res, 200, { ok: true, result });
  },

  // ───────── 养号 ─────────

  'GET /api/nurture': async (req, res) => {
    const db = getDb();
    send(res, 200, { ok: true, stats: warmupStats(db), recent: listWarmupEvents(db, { limit: 40 }) });
  },

  // 养号：默认真实执行。
  'POST /api/nurture': async (req, res) => {
    const body = await readBody(req);
    const result = await runNurtureSession({
      db: getDb(),
      client: new NurtureClient({ baseUrl: config.hostUrl }),
      keyword: String(body.keyword || '').trim(),
      videos: Number(body.videos) || 3,
      likePercent: body.likePercent === undefined ? 10 : Number(body.likePercent),
      collectPercent: body.collectPercent === undefined ? 10 : Number(body.collectPercent),
      sharePercent: body.sharePercent === undefined ? 10 : Number(body.sharePercent),
      dryRun: body.dryRun === true,
      confirm: body.dryRun === true ? true : body.confirm !== false,
      force: body.force === true,
    });
    send(res, result.ok ? 200 : 422, result);
  },

  // 采集实时进度（转发宿主 /progress），供看板显示「视频 8/26 · 评论 120」
  'GET /api/host/progress': async (req, res) => {
    try {
      const r = await fetch(config.hostUrl + '/progress', { signal: AbortSignal.timeout(4000) });
      send(res, 200, await r.json());
    } catch (e) {
      send(res, 200, { ok: false, message: e.message });
    }
  },

  'GET /api/host/status': async (req, res) => {
    try {
      const r = await new HttpCollector({ baseUrl: config.hostUrl }).status();
      send(res, 200, { ok: true, host: r });
    } catch (err) {
      send(res, 503, {
        ok: false,
        message: `无法连接 Electron 宿主（${config.hostUrl}）：${err.message}`,
        hint: '请先运行 node bin/host.mjs',
      });
    }
  },

  'POST /api/host/login': async (req, res) => {
    try {
      const r = await new HttpCollector({ baseUrl: config.hostUrl }).openLogin();
      send(res, 200, { ok: true, host: r });
    } catch (err) {
      send(res, 503, { ok: false, message: `无法连接 Electron 宿主：${err.message}` });
    }
  },

  // 启动一次任务：立即返回 runId，后台跑（单条判定 10~40s，不能阻塞 HTTP）
  'POST /api/tasks': async (req, res) => {
    const body = await readBody(req);
    try {
      // 入口解析一次：数据源、地区、人设、业务描述、过滤条件都在这里定下来
      const started = startCollection({ body });
      send(res, 202, {
        ok: true,
        runId: started.runId,
        keyword: started.options.keyword,
        source: started.options.source,
        rerunOfTaskId: started.options.rerunOfTaskId,
        paramsCompleteness: started.completeness,
      });
    } catch (err) {
      // 参数类错误是用户输入问题，按 400 返回；其余交给统一错误处理
      if (err.userInput) {
        return send(res, 400, { error: { message: err.message, code: err.code || 'BAD_REQUEST' } });
      }
      throw err;
    }
  },

  'GET /api/runs': async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const runId = url.searchParams.get('id');
    if (runId) {
      const r = runs.get(runId);
      if (!r) return send(res, 404, { error: { message: `未知 runId: ${runId}` } });
      return send(res, 200, { ok: true, runId, ...r });
    }
    send(res, 200, {
      ok: true,
      data: [...runs.entries()].map(([id, v]) => ({ runId: id, ...v })).sort((a, b) => b.startedAt - a.startedAt),
    });
  },
});

export function createServer() {
  return http.createServer(async (req, res) => {
    stats.requests++;
    if (req.method === 'OPTIONS') return send(res, 204, '');

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const key = `${req.method} ${url.pathname}`;
    const handler = ROUTES[key];

    if (!handler) {
    if (serveWeb(req, res, url)) return;
    return send(res, 404, { error: { message: `未实现: ${key}` } });
  }

    try {
      await handler(req, res);
    } catch (err) {
      stats.errors++;
      const isCli = err instanceof CliError;
      log('error', `${key} 失败`, { message: err.message, backend: err.backend });
      send(res, isCli ? 502 : 500, {
        error: {
          message: err.message,
          code: err.code || (isCli ? 'CLI_FAILED' : 'INTERNAL'),
          backend: err.backend ?? null,
          timedOut: err.timedOut ?? false,
          // 结构化输出失败时回传模型原文，便于定位提示词问题
          raw: err.raw ?? undefined,
          stderr: err.stderr ? String(err.stderr).slice(-1200) : undefined,
        },
      });
    }
  });
}

export function start() {
  const server = createServer();
  return new Promise((resolve) => {
    server.listen(config.port, config.host, () => {
      const addr = server.address();
      log('info', `AI 网关已启动 http://${config.host}:${addr.port}`);
      startMonitorScheduler();
      resolve({ server, url: `http://${config.host}:${addr.port}` });
    });
  });
}

/**
 * 监控自动轮询：每 60s 检查一次到期的监控任务，逐个串行跑下一轮。
 * 默认关闭——自动轮询会持续消耗 AI 调用，必须显式开启：
 *   HUOKE_MONITOR_AUTORUN=1   （旧前缀 ALISHAN_MONITOR_AUTORUN 仍兼容）
 */
function startMonitorScheduler() {
  if ((process.env.HUOKE_MONITOR_AUTORUN || process.env.ALISHAN_MONITOR_AUTORUN) !== '1') {
    log('info', '监控自动轮询未开启（需要 HUOKE_MONITOR_AUTORUN=1）');
    return;
  }
  let running = false;
  log('info', '监控自动轮询已开启（每 60s 检查）');

  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const db = getDb();
      const due = dueMonitors(db);
      // 定时轮次不读界面参数：沿用旧行为，业务描述为空（不限定行业）
      const { judge } = createAiJudge({ business: '', execute });
      for (const task of due) {
        log('info', `自动轮询监控任务「${task.keyword}」第 ${(task.round || 0) + 1} 轮`);
        // 自动轮询默认用真站采集；宿主不可用时会失败并记录，不会卡住队列
        await runMonitorCycle({
          db,
          taskId: task.id,
          collector: new HttpCollector({ baseUrl: config.hostUrl }),
          judge,
          onProgress: (e) => log('debug', `监控 ${task.id}: ${e.stage}`),
        });
        break; // 一轮只跑一个任务，避免并发压垮宿主与 AI
      }
    } catch (err) {
      log('error', `监控自动轮询异常: ${err.message}`);
    } finally {
      running = false;
    }
  }, 60_000).unref();
}


/** 串行入口：本地 CLI 后端一次只跑一个 AI 调用。 */
async function execute(args) {
  return serialized(() => executeInner(args));
}
