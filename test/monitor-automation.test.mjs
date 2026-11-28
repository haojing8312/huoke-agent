// 监控自动动作：配额、模板替换、无 secUid 跳过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.mjs';
import { normalizeAutomation, renderTemplate, runMonitorAutomation } from '../src/tasks/monitor-automation.mjs';

test('normalizeAutomation: 默认关 + 配额夹取', () => {
  const a = normalizeAutomation({});
  assert.equal(a.autoFollow, false);
  assert.equal(a.autoDm, false);
  assert.equal(a.followLimit, 10);
  assert.equal(a.dmLimit, 10);
  const b = normalizeAutomation({ autoFollow: true, followLimit: 9999, dmLimit: 0 });
  assert.equal(b.autoFollow, true);
  assert.equal(b.followLimit, 200, '上限夹到 200');
  assert.equal(b.dmLimit, 1, '下限夹到 1');
});

test('renderTemplate: 占位替换', () => {
  assert.equal(renderTemplate('你好{nickname}，{keyword}', { nickname: '小王', keyword: '健身' }), '你好小王，健身');
  assert.equal(renderTemplate('无占位', {}), '无占位');
});

test('runMonitorAutomation: 未开启时什么都不做', async () => {
  const db = openDb(':memory:');
  let called = 0;
  const r = await runMonitorAutomation({
    db,
    task: { keyword: '测试' },
    targets: [{ secUid: 'MS4x', nickname: 'a', text: 't' }],
    automation: { autoFollow: false, autoDm: false },
    followClient: { follow: async () => { called++; } },
    dmClient: { send: async () => { called++; } },
  });
  assert.equal(r.enabled, false);
  assert.equal(called, 0);
});

test('runMonitorAutomation: 没有 secUid 的目标被跳过', async () => {
  const db = openDb(':memory:');
  const r = await runMonitorAutomation({
    db,
    task: { keyword: '测试' },
    targets: [{ nickname: '无 secUid', text: 't' }],
    automation: { autoFollow: true, autoDm: true },
  });
  assert.equal(r.skipped, 1);
  assert.equal(r.follow, null);
  assert.equal(r.dm, null);
});

test('runMonitorAutomation: 真跑一遍（假客户端），验证配额与去重', async () => {
  const db = openDb(':memory:');
  const followed = [];
  const dmed = [];
  const followClient = {
    follow: async ({ secUid }) => {
      followed.push(secUid);
      return { ok: true, status: 'followed' };
    },
  };
  const dmClient = {
    send: async ({ secUid, text }) => {
      dmed.push({ secUid, text });
      return { ok: true, sent: true, typed: true };
    },
  };

  const targets = [
    { secUid: 'SEC_A', nickname: '甲', text: '多少钱' },
    { secUid: 'SEC_B', nickname: '乙', text: '求联系方式' },
    { secUid: 'SEC_C', nickname: '丙', text: '在哪买' },
  ];

  const r = await runMonitorAutomation({
    db,
    task: { keyword: '起号' },
    targets,
    automation: { autoFollow: true, followLimit: 2, autoDm: true, dmLimit: 1, delayMinMs: 1000, delayMaxMs: 1000, dmTemplate: '你好{nickname}，{keyword}方案' },
    followClient,
    dmClient,
    onProgress: () => {},
  });

  assert.equal(r.enabled, true);
  assert.equal(followed.length, 2, '关注配额 2');
  assert.equal(dmed.length, 1, '私信配额 1');
  assert.equal(r.follow.followed, 2);
  assert.equal(r.dm.sent, 1);
  assert.match(dmed[0].text, /你好/, '模板已渲染');
});

test('runMonitorAutomation: 已私信过的人不会重复发', async () => {
  const db = openDb(':memory:');
  const dmed = [];
  const dmClient = { send: async ({ secUid }) => { dmed.push(secUid); return { ok: true, sent: true, typed: true }; } };
  const args = {
    db,
    task: { keyword: 'k' },
    targets: [{ secUid: 'SEC_X', nickname: 'x', text: 't' }],
    automation: { autoDm: true, dmLimit: 5, delayMinMs: 1000, delayMaxMs: 1000 },
    dmClient,
  };
  await runMonitorAutomation(args);
  await runMonitorAutomation(args);
  assert.equal(dmed.length, 1, '第二次应跳过（alreadySent）');
});
