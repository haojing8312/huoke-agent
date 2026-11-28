// 集成测试：真实拉起本地 CLI，验证网关端到端可用。
// 会实际消耗一次 AI 调用额度；用 `npm run test:live` 单独跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.HUOKE_PORT = '0'; // 让内核分配端口，避免与开发实例冲突
process.env.HUOKE_CACHE_TTL_MS = '60000';

const { start } = await import('../src/server.mjs');
const { SCHEMAS } = await import('../src/prompts.mjs');
const { validate } = await import('../src/core.mjs');

let server;
let base;

before(async () => {
  const r = await start();
  server = r.server;
  base = r.url;
});

after(async () => {
  if (server) {
    await new Promise((res) => server.close(res));
  }
});

const post = async (path, body) => {
  const resp = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await resp.json();
  return { status: resp.status, json };
};

test('健康检查暴露后端与队列状态', async () => {
  const r = await fetch(`${base}/health`);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.ok(j.backends.codebuddy.available || j.backends.codex.available, '无可用后端');
  assert.equal(typeof j.concurrency, 'number');
});

test('OpenAI 兼容端点返回非空回复', async () => {
  const r = await post('/v1/chat/completions', {
    model: 'alishan-codebuddy',
    messages: [
      { role: 'system', content: '你是一个简洁的助手。' },
      { role: 'user', content: '用一句中文回答：1+1 等于几？' },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const content = r.json.choices?.[0]?.message?.content ?? '';
  assert.ok(content.length > 0, '回复为空');
  assert.ok(r.json.usage?.latency_ms > 0, '未记录延迟');
});

test('评论意向判定返回符合契约的 JSON', { timeout: 180_000 }, async () => {
  const r = await post('/api/ai/judge-comment', {
    comment: '这个怎么卖？多少钱一套，求链接',
    videoTitle: '抖音小店起号实操',
    keyword: '起号',
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.ok, true);

  const v = validate(r.json.data, SCHEMAS.commentIntent);
  assert.equal(v.ok, true, `契约不符: ${v.errors.join('; ')}`);

  // 语义断言：这句明显是购买意向
  assert.equal(r.json.data.isLead, true, `判定为非线索，reason=${r.json.data.reason}`);
  assert.ok(['high', 'medium'].includes(r.json.data.intent), `intent=${r.json.data.intent}`);
});

test('相同请求命中缓存（第二次不再调用 CLI）', { timeout: 180_000 }, async () => {
  const payload = {
    nickname: '小王',
    signature: '做电商的，想找稳定货源',
    followerCount: 1200,
    videoCount: 35,
    context: '起号',
  };
  const a = await post('/api/ai/score-lead', payload);
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(a.json.meta.cached, false);

  const b = await post('/api/ai/score-lead', payload);
  assert.equal(b.status, 200);
  assert.equal(b.json.meta.cached, true, '第二次未命中缓存');
  assert.deepEqual(b.json.data, a.json.data, '缓存返回的结果不一致');
});

test('未知路由返回 404', async () => {
  const r = await post('/api/nope', {});
  assert.equal(r.status, 404);
});
