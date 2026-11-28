// 单元测试：纯函数与基础设施，不调用 AI CLI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, validate, Gate, TtlCache } from '../src/core.mjs';
import { SCHEMAS } from '../src/prompts.mjs';
import { probeBackends } from '../src/backends.mjs';

test('extractJson: 纯 JSON', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
});

test('extractJson: 带 Markdown 围栏', () => {
  const t = '说明如下：\n```json\n{"isLead":true,"intent":"high"}\n```\n以上。';
  assert.deepEqual(extractJson(t), { isLead: true, intent: 'high' });
});

test('extractJson: 前后有散文', () => {
  const t = '我的判断是 {"score":82,"tier":"A"} 仅供参考';
  assert.deepEqual(extractJson(t), { score: 82, tier: 'A' });
});

test('extractJson: 嵌套对象与字符串内花括号', () => {
  const t = '结果: {"reason":"用户说\\"多少钱{\\"","n":1}';
  const v = extractJson(t);
  assert.equal(v.n, 1);
  assert.ok(v.reason.includes('多少钱'));
});

test('extractJson: 数组', () => {
  assert.deepEqual(extractJson('[1,2,3]'), [1, 2, 3]);
});

test('extractJson: 无法解析返回 undefined', () => {
  assert.equal(extractJson('完全没有 JSON'), undefined);
});

test('validate: 必填与枚举', () => {
  const ok = validate({ isLead: true, intent: 'high', confidence: 0.9, reason: 'x' }, SCHEMAS.commentIntent);
  assert.equal(ok.ok, true);

  const bad = validate({ isLead: true, intent: 'maybe', confidence: 0.9, reason: 'x' }, SCHEMAS.commentIntent);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('枚举')));
});

test('validate: 缺必填', () => {
  const r = validate({ score: 80 }, SCHEMAS.leadScore);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('score') === false && e.includes('缺少必填')));
});

test('validate: 类型与数组项', () => {
  const r = validate(
    { score: 80, tier: 'A', reason: 'ok', tags: ['a', 1] },
    SCHEMAS.leadScore,
  );
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('类型期望')));
});

test('Gate: 并发上限不被突破', async () => {
  const gate = new Gate(2);
  let active = 0;
  let peak = 0;
  const task = () =>
    gate.run(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
    });
  await Promise.all(Array.from({ length: 8 }, task));
  assert.ok(peak <= 2, `峰值并发 ${peak} 超过上限 2`);
});

test('TtlCache: 命中、过期、LRU 淘汰', async () => {
  const c = new TtlCache({ ttlMs: 50, max: 2 });
  c.set('a', 1);
  assert.equal(c.get('a'), 1);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(c.get('a'), undefined);

  c.set('x', 1);
  c.set('y', 2);
  c.set('z', 3); // 触发淘汰 x
  assert.equal(c.get('x'), undefined);
  assert.equal(c.get('z'), 3);
});

test('TtlCache.key 稳定且区分参数', () => {
  const a = TtlCache.key('codebuddy', 'm', 'p');
  const b = TtlCache.key('codebuddy', 'm', 'p');
  const c = TtlCache.key('codex', 'm', 'p');
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('probeBackends: 至少一个后端可用', () => {
  const b = probeBackends();
  const usable = Object.values(b).filter((x) => x.available);
  assert.ok(usable.length >= 1, '未探测到任何可用 CLI');
});

test('config: 未配置时取到合理默认值（不能是 0）', async () => {
  const { config } = await import('../src/config.mjs');
  // 回归点：Number(null) === 0 且 Number.isFinite(0) === true，
  // 曾经把「未配置」误当成 0，导致端口随机、CLI 超时 0。
  assert.equal(typeof config.port, 'number');
  assert.ok(config.port > 0, `port 不应为 0，实际 ${config.port}`);
  assert.ok(config.timeoutMs > 1000, `timeoutMs 过小: ${config.timeoutMs}`);
  assert.ok(config.concurrency >= 1, `concurrency 过小: ${config.concurrency}`);
  assert.ok(config.cacheTtlMs > 0, `cacheTtlMs 过小: ${config.cacheTtlMs}`);
  assert.match(config.hostUrl, /^http:\/\//);
  assert.ok(config.dbPath.endsWith('.db'), `dbPath 异常: ${config.dbPath}`);
});
