// 养号编排测试：假 client，不联网、不点赞。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.mjs';
import { recordWarmupEvent, listWarmupEvents, warmupStats, alreadyLiked, alreadyActed } from '../src/store/nurture.mjs';
import { runNurtureSession, keywordCooldownRemaining, KEYWORD_COOLDOWN_MS } from '../src/tasks/nurture.mjs';
import { resolveNurtureEngageAfterMs, rollPercent, rnd } from '../src/tasks/nurture-timing.mjs';

// 测试默认带关键词；显式传 keyword 仍可覆盖（电脑版无推荐流，关键词必填）
const runNurture = (o) => runNurtureSession({ keyword: 'kw', ...(o || {}) });

function fakeClient(payload) {
  const calls = [];
  return {
    calls,
    async nurture(p) {
      calls.push(p);
      return typeof payload === 'function' ? payload(p) : payload;
    },
  };
}

const HOST_OK = {
  ok: true,
  likePercent: 10,
  considered: 3,
  viewed: 3,
  liked: 0,
  wouldLike: 1,
  results: [
    { videoId: 'v1', action: 'view', author: 'A', title: 't1' },
    { videoId: 'v2', action: 'would-like', author: 'B', title: 't2', wouldLike: true },
    { videoId: 'v3', action: 'already-liked', author: 'C', title: 't3' },
  ],
};

test('默认 dryRun：以 browse 调宿主，不点赞', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  const r = await runNurture({ db, client: c, keyword: '一件代发', videos: 3, dryRun: true });

  assert.equal(r.mode, 'dryrun');
  assert.equal(r.stage, 'browse');
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].stage, 'browse');
  assert.equal(c.calls[0].confirm, false);
});

test('非 dryRun 未 confirm：拒绝且不调用宿主', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  await assert.rejects(() => runNurtureSession({ db, client: c, dryRun: false, confirm: false }), /confirm/);
  assert.equal(c.calls.length, 0);
});

test('动作落库：view / would-like / already-liked 都记录', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  const r = await runNurture({ db, client: c, dryRun: true });

  assert.equal(r.recorded, 3);
  const rows = listWarmupEvents(db, { taskId: r.taskId });
  assert.equal(rows.length, 3);
  const actions = rows.map((x) => JSON.parse(x.raw_data).action).sort();
  assert.deepEqual(actions, ['already-liked', 'view', 'would-like']);
  // dry-run 不应产生「已点赞」统计
  assert.equal(warmupStats(db).liked, 0);
});

test('真正点赞：matched=1，且统计计入', async () => {
  const db = openDb(':memory:');
  const c = fakeClient({
    ok: true,
    likePercent: 100,
    considered: 1,
    viewed: 1,
    liked: 1,
    wouldLike: 0,
    results: [{ videoId: 'v9', action: 'liked', likeConfirmed: true, author: 'X' }],
  });
  const r = await runNurture({ db, client: c, dryRun: false, confirm: true, videos: 1 });

  assert.equal(r.mode, 'live');
  assert.equal(c.calls[0].stage, 'engage');
  assert.equal(c.calls[0].confirm, true);
  assert.equal(r.liked, 1);
  assert.equal(warmupStats(db).liked, 1);
  assert.equal(alreadyLiked(db, 'v9'), true);
});

test('同一视频重复点赞被跳过', async () => {
  const db = openDb(':memory:');
  // 先手工记一条已点赞
  recordWarmupEvent(db, { taskId: 'old', videoId: 'v9', action: 'liked', matched: true });

  const c = fakeClient({
    ok: true,
    considered: 1,
    liked: 1,
    results: [{ videoId: 'v9', action: 'liked', likeConfirmed: true }],
  });
  const r = await runNurture({ db, client: c, dryRun: false, confirm: true, videos: 1 });

  assert.equal(r.skippedRepeat, 1);
  assert.equal(r.recorded, 0);
});

test('宿主失败：原样带回 code，不写库', async () => {
  const db = openDb(':memory:');
  const c = fakeClient({ ok: false, code: 'NO_VIDEOS', message: '没有找到可浏览的视频', results: [] });
  const r = await runNurture({ db, client: c, dryRun: true });

  assert.equal(r.ok, false);
  assert.equal(r.code, 'NO_VIDEOS');
  assert.equal(listWarmupEvents(db).length, 0);
});

test('点赞率透传给宿主', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  await runNurture({ db, client: c, dryRun: true, likePercent: 35 });
  assert.equal(c.calls[0].likePercent, 35);
});

test('同一批次内重复 action 不产生重复行', () => {
  const db = openDb(':memory:');
  recordWarmupEvent(db, { taskId: 't1', videoId: 'v1', action: 'view' });
  recordWarmupEvent(db, { taskId: 't1', videoId: 'v1', action: 'view' });
  assert.equal(listWarmupEvents(db, { taskId: 't1' }).length, 1);
});

test('关键词冷却：同一关键词 12 分钟内第二次被拒，且不调用宿主', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);

  const first = await runNurture({ db, client: c, keyword: '一件代发', dryRun: true });
  assert.equal(first.ok, true);
  assert.equal(c.calls.length, 1);
  assert.equal(keywordCooldownRemaining(db, '一件代发') > 0, true);

  const second = await runNurture({ db, client: c, keyword: '一件代发', dryRun: true });
  assert.equal(second.ok, false);
  assert.equal(second.code, 'KEYWORD_COOLDOWN');
  assert.match(second.message, /冷却/);
  assert.equal(c.calls.length, 1, '冷却期内不应再调宿主');
});

test('force 可跳过关键词冷却', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  await runNurture({ db, client: c, keyword: 'k1', dryRun: true });
  const again = await runNurture({ db, client: c, keyword: 'k1', dryRun: true, force: true });
  assert.equal(again.ok, true);
  assert.equal(c.calls.length, 2);
});

test('冷却只约束同一关键词，不同关键词互不影响', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  await runNurture({ db, client: c, keyword: 'kw-a', dryRun: true });
  const other = await runNurture({ db, client: c, keyword: 'kw-b', dryRun: true });
  assert.equal(other.ok, true);
  assert.equal(c.calls.length, 2);
});

test('无关键词：直接拒绝（电脑版无可用推荐流）', async () => {
  const db = openDb(':memory:');
  const c = fakeClient(HOST_OK);
  await assert.rejects(() => runNurtureSession({ db, client: c, keyword: '', dryRun: true }), /keyword 必填/);
  assert.equal(c.calls.length, 0);
});

test('冷却时长常量与原版一致（12 分钟）', () => {
  assert.equal(KEYWORD_COOLDOWN_MS, 720_000);
});

test('一个视频多个动作：各自落库，统计按动作区分', async () => {
  const db = openDb(':memory:');
  const c = fakeClient({
    ok: true,
    likePercent: 100,
    collectPercent: 100,
    sharePercent: 100,
    considered: 1,
    viewed: 1,
    liked: 1,
    collected: 1,
    shared: 1,
    results: [
      {
        videoId: 'v-multi',
        actions: ['liked', 'collected', 'shared'],
        action: 'liked',
        likeConfirmed: true,
        collectConfirmed: true,
        shareVia: 'panel',
        author: 'X',
      },
    ],
  });

  const r = await runNurture({ db, client: c, dryRun: false, confirm: true, videos: 1 });
  assert.equal(r.recorded, 3, '三个动作各记一条');

  const st = warmupStats(db);
  assert.equal(st.liked, 1);
  assert.equal(st.collected, 1);
  assert.equal(st.shared, 1);
  assert.equal(st.matched, 3);
  assert.equal(st.total, 3);

  // 三个动作各自独立去重
  assert.equal(alreadyLiked(db, 'v-multi'), true);
  assert.equal(alreadyActed(db, 'v-multi', 'collected'), true);
  assert.equal(alreadyActed(db, 'v-multi', 'shared'), true);
});

test('已做过的动作再次出现会被跳过', async () => {
  const db = openDb(':memory:');
  recordWarmupEvent(db, { taskId: 'old', videoId: 'v-x', action: 'collected', matched: true });

  const c = fakeClient({
    ok: true,
    considered: 1,
    results: [{ videoId: 'v-x', actions: ['collected', 'shared'], collectConfirmed: true, shareVia: 'panel' }],
  });
  const r = await runNurture({ db, client: c, dryRun: false, confirm: true, videos: 1 });

  assert.equal(r.skippedRepeat, 1, '收藏已做过');
  assert.equal(r.recorded, 1, '只有转发是新动作');
});

// ───────── 时序：原版 resolveNurtureEngageAfterMs 逐字对齐 ─────────

test('resolveNurtureEngageAfterMs: 短视频（≤12s）固定 800ms', () => {
  assert.equal(resolveNurtureEngageAfterMs(5000), 800);
  assert.equal(resolveNurtureEngageAfterMs(12000), 800);
  assert.equal(resolveNurtureEngageAfterMs(1000), 800);
});

test('resolveNurtureEngageAfterMs: 长视频 clamp 到 1500~5500ms', () => {
  assert.equal(resolveNurtureEngageAfterMs(15000), 1500); // 15000-14000=1000 → max(1500,1000)
  assert.equal(resolveNurtureEngageAfterMs(16000), 2000); // 2000
  assert.equal(resolveNurtureEngageAfterMs(20000), 5500); // 6000 → min 5500
  assert.equal(resolveNurtureEngageAfterMs(530700), 5500); // 极长视频仍 5500
});

test('resolveNurtureEngageAfterMs: 时长未知时按 cap 的 20% 并 clamp 2000~5000', () => {
  assert.equal(resolveNurtureEngageAfterMs(0, 8000), 2000); // 1600 → max 2000
  assert.equal(resolveNurtureEngageAfterMs(0, 3000), 2000); // 600 → max 2000
  assert.equal(resolveNurtureEngageAfterMs(0, 30000), 5000); // 6000 → min 5000
});

test('rollPercent: 边界确定，中间按概率', () => {
  assert.equal(rollPercent(100), true);
  assert.equal(rollPercent(0), false);
  assert.equal(rollPercent(-5), false);
  assert.equal(rollPercent(150), true);

  let hits = 0;
  for (let i = 0; i < 2000; i++) if (rollPercent(50)) hits++;
  assert.ok(hits > 800 && hits < 1200, `50% 应该接近 1000，实际 ${hits}`);
});

test('rnd: 落在闭区间内', () => {
  for (let i = 0; i < 200; i++) {
    const v = rnd(500, 1100);
    assert.ok(v >= 500 && v <= 1100, `越界: ${v}`);
  }
  assert.equal(rnd(7, 7), 7);
});
