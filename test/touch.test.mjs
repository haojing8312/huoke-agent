// 触达编排测试：全部用假 client，不联网、不发真实私信。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.mjs';
import { logOutreach, alreadySent, outreachStats } from '../src/store/outreach.mjs';
import { runOutreach } from '../src/tasks/touch.mjs';

const LEADS = [
  { id: 'l1', sec_uid: 'SEC_1', nickname: '小王' },
  { id: 'l2', sec_uid: 'SEC_2', nickname: '李姐' },
  { id: 'l3', sec_uid: '', nickname: '无号' }, // 缺 secUid，应被过滤
];

/** 记录调用的假 client；按队列返回预设结果。 */
function fakeClient(script = []) {
  const calls = [];
  let i = 0;
  return {
    calls,
    async send(p) {
      calls.push(p);
      const r = script[i] ?? { ok: true, sent: true };
      i++;
      return r;
    },
  };
}

test('默认 dryRun：强制降级为 type，绝不发送', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  const s = await runOutreach({ db, leads: LEADS, client: c, dryRun: true, stage: 'send' });

  assert.equal(s.mode, 'dryrun');
  assert.equal(s.stage, 'type');
  assert.ok(c.calls.length >= 1);
  for (const call of c.calls) {
    assert.equal(call.stage, 'type', 'dryRun 下 stage 必须是 type');
  }
});

test('非 dryRun 但未 confirm：直接拒绝', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  await assert.rejects(
    () => runOutreach({ db, leads: LEADS, client: c, dryRun: false, confirm: false }),
    /confirm/,
  );
  assert.equal(c.calls.length, 0, '拒绝时不应发生任何调用');
});

test('缺 secUid 的线索被过滤', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  const s = await runOutreach({ db, leads: LEADS, client: c, dryRun: true });
  assert.equal(c.calls.length, 2, '两条有 secUid 的线索');
  assert.ok(s.results.every((r) => r.secUid !== ''));
});

test('已触达过的线索跳过，不重复打扰', async () => {
  const db = openDb(':memory:');
  logOutreach(db, { leadId: 'l1', secUid: 'SEC_1', nickname: '小王', text: '你好', status: 'sent' });

  const c = fakeClient();
  const s = await runOutreach({ db, leads: LEADS, client: c, dryRun: false, confirm: true });

  assert.equal(alreadySent(db, { leadId: 'l1' }), true);
  assert.equal(s.skipped, 1);
  assert.equal(c.calls.length, 1, '只有 l2 会被调用');
  assert.equal(c.calls[0].secUid, 'SEC_2');
});

test('风控命中：熔断整批，后续不再调用', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([
    { ok: true, sent: true }, // l1 成功
    { ok: false, code: 'RISK_DETECTED', message: '验证页' }, // l2 风控
    { ok: true, sent: true }, // 不应被调用
  ]);
  const s = await runOutreach({
    db,
    leads: LEADS,
    client: c,
    dryRun: false,
    confirm: true,
    minDelayMs: 0,
    maxDelayMs: 0,
  });

  assert.equal(s.blocked, true);
  assert.match(s.stoppedReason, /风控中止/);
  assert.equal(s.sent, 1);
  assert.equal(c.calls.length, 2, '熔断后不应继续调用');

  const stats = outreachStats(db);
  assert.ok(stats.byStatus.some((x) => x.status === 'blocked'), '应留下 blocked 记录');
});

test('可重试错误：失败后重试一次', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([
    { ok: false, code: 'EDITOR_TIMEOUT', message: '超时' },
    { ok: true, sent: true },
  ]);
  const s = await runOutreach({
    db,
    leads: [LEADS[0]],
    client: c,
    dryRun: false,
    confirm: true,
    retries: 1,
    minDelayMs: 0,
    maxDelayMs: 0,
  });

  assert.equal(c.calls.length, 2, '应重试一次');
  assert.equal(s.sent, 1);
  assert.equal(s.failed, 0);
});

test('不可重试错误：不重试，记为失败', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([{ ok: false, code: 'NO_CHAT_BUTTON', message: '没有私信入口' }]);
  const s = await runOutreach({
    db,
    leads: [LEADS[0]],
    client: c,
    dryRun: false,
    confirm: true,
    retries: 1,
  });

  assert.equal(c.calls.length, 1, 'NO_CHAT_BUTTON 不应重试');
  assert.equal(s.failed, 1);
  assert.equal(outreachStats(db).byStatus[0].status, 'failed');
});

test('maxCount 限制批量大小', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  await runOutreach({ db, leads: LEADS, client: c, dryRun: true, maxCount: 1 });
  assert.equal(c.calls.length, 1);
});

test('模板占位符替换', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  await runOutreach({
    db,
    leads: [LEADS[0]],
    client: c,
    dryRun: true,
    textTemplate: '你好{nickname}，关于{keyword}想聊一下',
    keyword: '一件代发',
  });
  assert.equal(c.calls[0].text, '你好小王，关于一件代发想聊一下');
});

test('dryRun 下成功输入记为 typed，而不是 sent', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([{ ok: true, typed: { length: 10 } }]);
  const s = await runOutreach({ db, leads: [LEADS[0]], client: c, dryRun: true });

  assert.equal(s.sent, 0);
  assert.equal(s.typed, 1);
  const row = db.prepare('SELECT status FROM outreach_log LIMIT 1').get();
  assert.equal(row.status, 'typed');
});
