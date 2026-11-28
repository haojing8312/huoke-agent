// 关注编排测试：假 client，不联网、不关注真人。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.mjs';
import { logOutreach, alreadyDone, outreachStats } from '../src/store/outreach.mjs';
import { runFollowBatch } from '../src/tasks/follow.mjs';

const LEADS = [
  { id: 'l1', sec_uid: 'SEC_1', nickname: '小王' },
  { id: 'l2', sec_uid: 'SEC_2', nickname: '李姐' },
  { id: 'l3', sec_uid: '', nickname: '无号' },
];

function fakeClient(script = []) {
  const calls = [];
  let i = 0;
  return {
    calls,
    async follow(p) {
      calls.push(p);
      const r = script[i] ?? { ok: true, followed: true };
      i++;
      return r;
    },
  };
}

test('默认 dryRun：只开到主页探测，不点击', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([{ ok: true, canFollow: true }]);
  const s = await runFollowBatch({ db, leads: LEADS, client: c, dryRun: true, stage: 'click' });

  assert.equal(s.mode, 'dryrun');
  assert.equal(s.stage, 'open');
  for (const call of c.calls) assert.equal(call.stage, 'open');
  assert.equal(s.followed, 0);
});

test('非 dryRun 未 confirm：直接拒绝且不发起调用', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  await assert.rejects(() => runFollowBatch({ db, leads: LEADS, client: c, dryRun: false, confirm: false }), /confirm/);
  assert.equal(c.calls.length, 0);
});

test('缺 secUid 的线索被过滤', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  await runFollowBatch({ db, leads: LEADS, client: c, dryRun: true });
  assert.equal(c.calls.length, 2);
});

test('已关注过的跳过；私信记录不影响关注去重', async () => {
  const db = openDb(':memory:');
  // 只有一条私信成功记录 —— 不应让关注任务跳过
  logOutreach(db, { leadId: 'l2', secUid: 'SEC_2', nickname: '李姐', channel: 'dm', text: 'hi', status: 'sent' });

  assert.equal(alreadyDone(db, { leadId: 'l2', channel: 'follow', okStatuses: ['followed'] }), false, 'dm 记录不应算作已关注');

  const c = fakeClient();
  const s = await runFollowBatch({ db, leads: LEADS, client: c, dryRun: true });
  assert.equal(s.skipped, 0);
  assert.equal(c.calls.length, 2);

  // 记一条关注成功后再跑，应跳过
  logOutreach(db, { leadId: 'l1', secUid: 'SEC_1', nickname: '小王', channel: 'follow', text: '(关注)', status: 'followed' });
  const c2 = fakeClient();
  const s2 = await runFollowBatch({ db, leads: LEADS, client: c2, dryRun: true });
  assert.equal(s2.skipped, 1);
  assert.equal(c2.calls.length, 1, '只处理未关注的那条');
});

test('已是关注态：记为 followed 而非失败', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([{ ok: true, alreadyFollowing: true }]);
  const s = await runFollowBatch({
    db,
    leads: [LEADS[0]],
    client: c,
    dryRun: false,
    confirm: true,
  });

  assert.equal(s.alreadyFollowing, 1);
  assert.equal(s.failed, 0);
  const row = db.prepare("SELECT status FROM outreach_log WHERE channel='follow'").get();
  assert.equal(row.status, 'followed', '已关注也应记为成功态，避免下次重复探测');
});

test('风控命中：熔断整批', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([
    { ok: true, followed: true },
    { ok: false, code: 'RISK_DETECTED', message: '验证页' },
    { ok: true, followed: true },
  ]);
  const s = await runFollowBatch({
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
  assert.equal(s.followed, 1);
  assert.equal(c.calls.length, 2);
  assert.ok(outreachStats(db).byStatus.some((x) => x.status === 'blocked'));
});

test('可重试错误重试一次后成功', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([
    { ok: false, code: 'CLICK_FAILED', message: '点击失败' },
    { ok: true, followed: true },
  ]);
  const s = await runFollowBatch({
    db,
    leads: [LEADS[0]],
    client: c,
    dryRun: false,
    confirm: true,
    retries: 1,
    minDelayMs: 0,
    maxDelayMs: 0,
  });

  assert.equal(c.calls.length, 2);
  assert.equal(s.followed, 1);
  assert.equal(s.failed, 0);
});

test('不可重试错误（无关注按钮）不重试', async () => {
  const db = openDb(':memory:');
  const c = fakeClient([{ ok: false, code: 'NO_FOLLOW_BUTTON', message: '未找到关注按钮' }]);
  const s = await runFollowBatch({
    db,
    leads: [LEADS[0]],
    client: c,
    dryRun: false,
    confirm: true,
    retries: 1,
  });

  assert.equal(c.calls.length, 1);
  assert.equal(s.failed, 1);
});

test('maxCount 限制批量', async () => {
  const db = openDb(':memory:');
  const c = fakeClient();
  await runFollowBatch({ db, leads: LEADS, client: c, dryRun: true, maxCount: 1 });
  assert.equal(c.calls.length, 1);
});
