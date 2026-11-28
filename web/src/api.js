// 统一 API 客户端：所有请求都走同源 /api，网关那边已经实现。
const BASE = '';

async function request(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { 'content-type': 'application/json; charset=utf-8' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = json;
    throw err;
  }
  return json;
}

const get = (p, opts) => request(p, opts);
const post = (p, body, opts) => request(p, { ...opts, method: 'POST', body: body || {} });

export const api = {
  health: () => get('/health'),

  // 看板 / 线索
  dashboard: () => get('/api/dashboard'),
  leads: (params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ).toString();
    return get('/api/leads' + (qs ? `?${qs}` : ''));
  },
  leadDetail: (id) => get('/api/leads/detail?id=' + encodeURIComponent(id)),

  // 智能体
  personas: () => get('/api/personas'),
  personaSave: (body) => post('/api/personas', body),
  personaDelete: (id) => request('/api/personas?id=' + encodeURIComponent(id), { method: 'DELETE' }),

  // 话术模板
  dmTemplates: () => get('/api/dm-templates'),
  dmTemplateSave: (body) => post('/api/dm-templates', body),
  dmTemplateDelete: (id) => request('/api/dm-templates?id=' + encodeURIComponent(id), { method: 'DELETE' }),

  // 批量私信队列（后台跑，返回 runId）
  outreachQueue: (body) => post('/api/outreach/queue', body),

  comments: (params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ).toString();
    return get('/api/comments' + (qs ? `?${qs}` : ''));
  },

  // 任务 / 运行
  submitTask: (body) => post('/api/tasks', body),
  runs: (id) => get('/api/runs' + (id ? `?id=${encodeURIComponent(id)}` : '')),
  tasksList: (limit = 50) => get('/api/tasks/list?limit=' + limit),
  taskRerun: (id, options = {}) => post('/api/tasks/rerun', { id, ...options }),
  runCancel: (runId) => post('/api/runs/cancel', { runId }),
  hostProgress: () => get('/api/host/progress'),
  hostStatus: () => get('/api/host/status'),
  hostLogin: () => post('/api/host/login'),

  // 触达
  outreach: () => get('/api/outreach'),
  outreachOne: (body) => post('/api/outreach', body),
  follow: (body) => post('/api/follow', body),

  // 监控
  monitors: () => get('/api/monitors'),
  monitorDetail: (id) => get('/api/monitors/detail' + (id ? `?id=${encodeURIComponent(id)}` : '')),
  monitorSave: (body) => post('/api/monitors', body),
  monitorRun: (body) => post('/api/monitors/run', body),

  // 养号
  nurture: () => get('/api/nurture'),
  nurtureRun: (body) => post('/api/nurture', body),

  // 发布
  publish: (body) => post('/api/publish', body),

  // AI
  judgeComment: (body) => post('/api/ai/judge-comment', body),
  judgeCommentBatch: (body) => post('/api/ai/judge-comment-batch', body),
  scoreLead: (body) => post('/api/ai/score-lead', body),
  dmReply: (body) => post('/api/ai/dm-reply', body),
};

export default api;
