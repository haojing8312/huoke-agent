// 监控任务测试：假采集器 + 假判定，不联网、不耗 AI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.mjs';
import {
  createMonitorTask,
  getMonitorTask,
  listMonitorTasks,
  listMatches,
  matchStats,
  listCycles,
  createMonitorTask as mk,
} from '../src/store/monitor.mjs';
import { runMonitorCycle, prefilter, dueMonitors } from '../src/tasks/monitor.mjs';

/** 可编排的假采集器：按轮次返回不同评论。 */
function stagedCollector(rounds) {
  let i = 0;
  return {
    async collect() {
      const r = rounds[Math.min(i, rounds.length - 1)];
      i++;
      return r;
    },
  };
}

const V1 = { id: 'v1', title: '一件代发实操', author: '老王' };

function comment(author, text, secUid) {
  return { videoId: 'v1', videoTitle: V1.title, author, text, secUid };
}

/** 按关键词判定的假 AI。 */
function judgeByKeyword({ comment }) {
  const t = String(comment || '');
  if (/怎么卖|多少钱|求链接/.test(t)) return { isLead: true, intent: 'high', confidence: 1, reason: '询价' };
  if (/货源|怎么合作|求带/.test(t)) return { isLead: true, intent: 'medium', confidence: .8, reason: '合作意向' };
  return { isLead: false, intent: 'low', confidence: .9, reason: '普通互动' };
}

test('创建与查询监控任务', () => {
  const db = openDb(':memory:');
  const id = createMonitorTask(db, { keyword: '一件代发', filterKeywords: ['怎么', '货源'] });
  const t = getMonitorTask(db, id);
  assert.equal(t.keyword, '一件代发');
  assert.equal(t.filter_keywords, '怎么,货源');
  assert.equal(t.status, 'idle');
  assert.equal(listMonitorTasks(db).length, 1);
});

test('一轮：采集 → 预筛 → 判定 → 命中入库', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: '一件代发' });

  const c = stagedCollector([
    {
      videos: [V1],
      comments: [
        comment('小王', '这个怎么卖？求链接', 'SEC_A'),
        comment('路人', '路过看看', 'SEC_B'),
        comment('李姐', '我在做女装，货源不稳，能带带我吗', 'SEC_C'),
      ],
    },
  ]);

  const s = await runMonitorCycle({ db, taskId, collector: c, judge: judgeByKeyword });

  assert.equal(s.status, 'done');
  assert.equal(s.round, 1);
  assert.equal(s.videos, 1);
  assert.equal(s.comments, 3);
  assert.equal(s.judged, 3);
  assert.equal(s.matched, 2, '两条应判为命中');
  assert.equal(s.newAlerts, 2);
  assert.equal(s.matchedTotal, 2);

  const matches = listMatches(db, taskId);
  assert.equal(matches.length, 3, '每个用户一行');
  const hit = matches.filter((m) => m.matched).map((m) => m.nickname);
  // 用集合比较：中文 sort() 按 UTF-16 码位排序，直接比数组会依赖排序规则
  assert.deepEqual(new Set(hit), new Set(['李姐', '小王']));

  // 轮次记录
  const cycles = listCycles(db, taskId);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].round, 1);
  assert.equal(cycles[0].status, 'done');
  assert.ok(cycles[0].ended_at >= cycles[0].started_at);

  // 任务状态回到 idle
  assert.equal(getMonitorTask(db, taskId).status, 'idle');
});

test('第二轮到同一批评论：命中不重复、告警为 0', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: '一件代发' });
  const batch = { videos: [V1], comments: [comment('小王', '这个怎么卖？求链接', 'SEC_A')] };

  const s1 = await runMonitorCycle({ db, taskId, collector: stagedCollector([batch]), judge: judgeByKeyword });
  assert.equal(s1.round, 1);
  assert.equal(s1.newAlerts, 1);

  const s2 = await runMonitorCycle({ db, taskId, collector: stagedCollector([batch]), judge: judgeByKeyword });
  assert.equal(s2.round, 2);
  assert.equal(s2.matched, 1, '仍判为命中');
  assert.equal(s2.newAlerts, 0, '同一用户同一句话不应再次告警');
  assert.equal(s2.matchedTotal, 1, '用户去重后仍是一条');

  assert.equal(listMatches(db, taskId).length, 1, '不应新增行');
  assert.equal(listCycles(db, taskId).length, 2);
});

test('后续轮次出现新用户：只对新增命中告警', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: '一件代发' });

  const r1 = { videos: [V1], comments: [comment('小王', '怎么卖', 'SEC_A')] };
  const r2 = {
    videos: [V1],
    comments: [comment('小王', '怎么卖', 'SEC_A'), comment('李姐', '求带货源', 'SEC_C')],
  };

  const s1 = await runMonitorCycle({ db, taskId, collector: stagedCollector([r1, r2]), judge: judgeByKeyword });
  assert.equal(s1.newAlerts, 1);

  const s2 = await runMonitorCycle({ db, taskId, collector: stagedCollector([r2]), judge: judgeByKeyword });
  assert.equal(s2.matched, 2);
  assert.equal(s2.newAlerts, 1, '只有李姐是新的');
  assert.equal(s2.matchedTotal, 2);
});

test('预筛：不命中过滤词的评论不调用 AI', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: '一件代发', filterKeywords: ['怎么卖', '货源'] });

  let judgeCalls = 0;
  const judge = (args) => {
    judgeCalls++;
    return judgeByKeyword(args);
  };

  const s = await runMonitorCycle({
    db,
    taskId,
    collector: stagedCollector([
      {
        videos: [V1],
        comments: [
          comment('小王', '这个怎么卖？', 'SEC_A'), // 命中「怎么卖」
          comment('路人', '拍得好', 'SEC_B'), // 被预筛掉
          comment('李姐', '货源稳吗', 'SEC_C'), // 命中「货源」
        ],
      },
    ]),
    judge,
  });

  assert.equal(s.comments, 3);
  assert.equal(s.prefilteredOut, 1);
  assert.equal(judgeCalls, 2, '预筛掉的不应调用 AI');
  assert.equal(s.matched, 2);
});

test('prefilter 纯函数行为', () => {
  assert.deepEqual(prefilter('怎么卖', []), { pass: true, hits: [] });
  assert.deepEqual(prefilter('这个怎么卖', ['怎么卖']), { pass: true, hits: ['怎么卖'] });
  assert.equal(prefilter('无关内容', ['怎么卖']).pass, false);
  assert.equal(prefilter('怎么卖和货源', ['怎么卖', '货源']).hits.length, 2);
});

test('达到最大轮次后跳过', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: 'k', maxRounds: 1 });
  const batch = { videos: [V1], comments: [comment('小王', '怎么卖', 'SEC_A')] };

  const s1 = await runMonitorCycle({ db, taskId, collector: stagedCollector([batch]), judge: judgeByKeyword });
  assert.equal(s1.round, 1);

  const s2 = await runMonitorCycle({ db, taskId, collector: stagedCollector([batch]), judge: judgeByKeyword });
  assert.equal(s2.skipped, true);
  assert.match(s2.reason, /最大轮次/);
  assert.equal(getMonitorTask(db, taskId).status, 'finished');
});

test('单条判定失败不拖垮整轮', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: 'k' });
  let n = 0;
  const flaky = (args) => {
    n++;
    if (n === 1) throw new Error('模型超时');
    return judgeByKeyword(args);
  };

  const s = await runMonitorCycle({
    db,
    taskId,
    collector: stagedCollector([
      { videos: [V1], comments: [comment('A', '怎么卖', 'S1'), comment('B', '求带货源', 'S2')] },
    ]),
    judge: flaky,
  });

  assert.equal(s.status, 'done-partial');
  assert.equal(s.errors.length, 1);
  assert.equal(s.judged, 1);
  assert.equal(s.matched, 1);
  assert.equal(listCycles(db, taskId)[0].status, 'done-partial');
});

test('matched 一旦为真不因后续判定回退', async () => {
  const db = openDb(':memory:');
  const taskId = createMonitorTask(db, { keyword: 'k' });

  await runMonitorCycle({
    db,
    taskId,
    collector: stagedCollector([{ videos: [V1], comments: [comment('小王', '怎么卖', 'SEC_A')] }]),
    judge: judgeByKeyword,
  });
  assert.equal(matchStats(db, taskId).matched, 1);

  // 第二轮同一用户但内容不构成命中
  const s2 = await runMonitorCycle({
    db,
    taskId,
    collector: stagedCollector([{ videos: [V1], comments: [comment('小王', '好看', 'SEC_A')] }]),
    judge: judgeByKeyword,
  });
  assert.equal(s2.matched, 0);
  assert.equal(matchStats(db, taskId).matched, 1, '历史命中应保留');
});

test('dueMonitors：到期筛选', () => {
  const db = openDb(':memory:');
  createMonitorTask(db, { keyword: 'a', intervalMs: 1000 });
  const now = Date.now();
  // 从未运行过 → 到期
  assert.equal(dueMonitors(db, now).length, 1);

  const id = listMonitorTasks(db)[0].id;
  db.prepare('UPDATE monitor_tasks SET last_run_at = ? WHERE id = ?').run(now, id);
  assert.equal(dueMonitors(db, now).length, 0, '刚跑过不应到期');
  assert.equal(dueMonitors(db, now + 2000).length, 1, '超过间隔应到期');
});
