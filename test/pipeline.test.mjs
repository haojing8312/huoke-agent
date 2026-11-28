// 垂直切片测试：夹具采集 + 假判定，离线验证「采集 → 判定 → 入库 → 统计」全链路。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/store/db.mjs';
import * as repo from '../src/store/repo.mjs';
import { FixtureCollector, SAMPLE_FIXTURE, ElectronCollector } from '../src/pipeline/collector.mjs';
import { runLeadgenTask } from '../src/pipeline/index.mjs';

/** 确定性的假判定：按关键词规则模拟 AI，避免测试依赖模型随机性。 */
function fakeJudge({ comment }) {
  const t = String(comment || '');
  if (/怎么卖|多少钱|求链接|怎么收费/.test(t)) {
    return { isLead: true, intent: 'high', confidence: 1, reason: '直接询价', suggestedReply: '私信你' };
  }
  if (/货源|带带|怎么合作/.test(t)) {
    return { isLead: true, intent: 'medium', confidence: 0.8, reason: '表达合作兴趣' };
  }
  return { isLead: false, intent: 'none', confidence: 0.9, reason: '普通互动' };
}

test('端到端: 夹具采集 → 判定 → 入库 → 统计', async () => {
  const db = openDb(':memory:');
  const events = [];

  const summary = await runLeadgenTask({
    db,
    keyword: '起号',
    collector: new FixtureCollector(SAMPLE_FIXTURE),
    judge: fakeJudge,
    onProgress: (e) => events.push(e.stage),
  });

  assert.equal(summary.status, 'done');
  assert.equal(summary.videos, 2);
  assert.equal(summary.comments, 4);
  assert.equal(summary.judged, 4);
  // 规则：只有 high 进线索库；medium 仍写入判定表，供人工筛
  assert.equal(summary.leads, 1, '只有 1 条高意向进线索库');
  assert.equal(summary.highIntention, 1);
  assert.deepEqual(summary.byIntent, { high: 1, none: 2, medium: 1 });
  // judging 是新加的进度事件（本地筛完 → 批量提交 AI），允许出现多次
  assert.deepEqual(
    events.filter((e) => e !== 'judging'),
    ['collect', 'collected', 'finished'],
  );

  // 任务落库
  const task = repo.getTask(db, summary.taskId);
  assert.equal(task.status, 'done');
  assert.equal(task.remark, '起号');

  // 评论判定落库
  const judgements = repo.listCommentJudgements(db, { taskId: summary.taskId });
  assert.equal(judgements.length, 4);

  // 线索落库
  const leads = repo.listLeads(db);
  assert.equal(leads.length, 1, '只有 high 进线索库');
  const high = repo.listLeads(db, { onlyHighIntention: true });
  assert.equal(high.length, 1);
  assert.equal(high[0].nickname, '小王');
  assert.equal(high[0].search_keyword, '起号');

  // 视频去重落库，且记录了每视频线索数
  assert.equal(repo.isVideoProcessed(db, 'v1001'), true);
  const v1 = db.prepare('SELECT * FROM processed_videos WHERE video_id = ?').get('v1001');
  assert.equal(v1.lead_count, 1);

  // 看板统计
  const s = repo.dashboardStats(db);
  assert.equal(s.leadTotal, 1);
  assert.equal(s.highIntention, 1);
  assert.equal(s.comments, 4);
  assert.equal(s.videos, 2);
});

test('幂等: 同一批数据跑两次，线索不翻倍', async () => {
  const db = openDb(':memory:');
  const collector = new FixtureCollector(SAMPLE_FIXTURE);

  const a = await runLeadgenTask({ db, keyword: '起号', collector, judge: fakeJudge });
  const b = await runLeadgenTask({ db, keyword: '起号', collector, judge: fakeJudge });

  assert.equal(a.leads, 1);
  assert.equal(b.leads, 0, '第二次不应新增线索');
  assert.equal(repo.listLeads(db).length, 1, '线索总数仍为 1（只有 high）');

  // 判定的指纹包含 taskId：两次运行是两个任务，各记 4 条 → 8 行。
  // 线索才是全局去重（sec_uid 唯一索引），所以线索不翻倍。
  assert.equal(repo.listCommentJudgements(db).length, 8, '每个任务各记录 4 条判定');
});

test('容错: 单条判定抛错不拖垮整任务', async () => {
  const db = openDb(':memory:');
  let n = 0;
  const flaky = (args) => {
    n++;
    if (n === 2) throw new Error('模拟模型超时');
    return fakeJudge(args);
  };

  const summary = await runLeadgenTask({
    db,
    keyword: '起号',
    collector: new FixtureCollector(SAMPLE_FIXTURE),
    judge: flaky,
  });

  assert.equal(summary.status, 'done-partial');
  assert.equal(summary.errors.length, 1);
  assert.match(summary.errors[0].message, /模拟模型超时/);
  assert.equal(summary.judged, 3);
  assert.equal(repo.getTask(db, summary.taskId).status, 'done-partial');
});

test('采集器契约: ElectronCollector 需要 pageRunner', () => {
  assert.throws(() => new ElectronCollector({}), /pageRunner/);
});

test('采集器契约: ElectronCollector 转交 keyword 与上限', async () => {
  let got = null;
  const c = new ElectronCollector({
    pageRunner: async (args) => {
      got = args;
      return { videos: [], comments: [] };
    },
  });
  await c.collect({ keyword: '女装', maxVideos: 5, maxComments: 20 });
  assert.equal(got.keyword, '女装');
  assert.equal(got.maxVideos, 5);
  assert.equal(got.maxComments, 20);
});

test('参数校验: 缺 keyword 直接报错', async () => {
  const db = openDb(':memory:');
  await assert.rejects(
    () => runLeadgenTask({ db, keyword: '', collector: new FixtureCollector(SAMPLE_FIXTURE), judge: fakeJudge }),
    /keyword 必填/,
  );
});


test('分层判定: 本地能判掉的评论不调用 AI', async () => {
  const db = openDb(':memory:');
  let aiCalls = 0;
  const countingJudge = (args) => {
    aiCalls++;
    return fakeJudge(args);
  };

  const fixture = {
    videos: [{ id: 'v1', title: '测试视频', author: '作者', url: 'https://www.douyin.com/video/v1' }],
    comments: [
      { videoId: 'v1', videoTitle: '测试视频', author: 'A', text: '666' },
      { videoId: 'v1', videoTitle: '测试视频', author: 'B', text: '哈哈哈哈' },
      { videoId: 'v1', videoTitle: '测试视频', author: 'C', text: '多少钱' },
      { videoId: 'v1', videoTitle: '测试视频', author: 'D', text: '加我微信领资料' },
      { videoId: 'v1', videoTitle: '测试视频', author: '作者', text: '这个怎么卖' },
      { videoId: 'v1', videoTitle: '测试视频', author: 'E', text: '教程' },
    ],
  };

  const summary = await runLeadgenTask({
    db,
    keyword: '测试',
    collector: new FixtureCollector(fixture),
    judge: countingJudge,
    intentRules: { excludedKeywords: ['领资料'], excludeAuthor: true },
  });

  // 666 / 哈哈哈哈 / 多少钱 / 领资料 / 作者本人 都在本地判掉
  assert.equal(summary.judged, 5, '作者本人的评论被过滤，剩 5 条进入判定');
  assert.equal(summary.filtered, 1, '作者本人评论被跳过');
  assert.equal(summary.aiJudged, 1, '只有「教程」需要调 AI');
  assert.equal(summary.localJudged, 4);
  assert.equal(aiCalls, 1, 'AI 实际只被调用 1 次');
  assert.equal(summary.bySource.local, 3);
  assert.equal(summary.bySource['excluded-keyword'], 1);
});

test('分层判定: keyword 模式完全不调用 AI', async () => {
  const db = openDb(':memory:');
  let aiCalls = 0;
  const summary = await runLeadgenTask({
    db,
    keyword: '测试',
    collector: new FixtureCollector(SAMPLE_FIXTURE),
    judge: () => {
      aiCalls++;
      return { isLead: false, intent: 'none', confidence: 1, reason: 'x' };
    },
    intentRules: { matchMode: 'keyword', intentionKeywords: ['多少钱', '货源'] },
  });

  assert.equal(aiCalls, 0, 'keyword 模式不应调用 AI');
  assert.equal(summary.localJudged, summary.judged);
  assert.equal(summary.leads, 2, '「多少钱」和「货源」两条命中');
});

test('批量判定: 越界与冲突索引不按位置兜底，错误的 high 不给其他评论建线索', async () => {
  const db = openDb(':memory:');
  const fixture = {
    videos: [{ id: 'vbad', title: '批量索引测试', author: '作者' }],
    comments: [
      { videoId: 'vbad', videoTitle: '批量索引测试', author: '甲', text: '今天聊聊柜子的板材', secUid: 'SEC_BAD_1' },
      { videoId: 'vbad', videoTitle: '批量索引测试', author: '乙', text: '这个颜色挺好看的', secUid: 'SEC_BAD_2' },
      { videoId: 'vbad', videoTitle: '批量索引测试', author: '丙', text: '我先收藏一下', secUid: 'SEC_BAD_3' },
    ],
  };
  const none = { isLead: false, intent: 'none', confidence: 1, reason: '普通互动' };
  let batchCalls = 0;
  let singleCalls = 0;

  const summary = await runLeadgenTask({
    db,
    keyword: '批量索引',
    collector: new FixtureCollector(fixture),
    judge: async () => {
      singleCalls++;
      return none;
    },
    judgeBatch: async ({ items }) => {
      batchCalls++;
      // 越界 index=7 故意给 high；index=1 两条互相冲突（high / medium）
      return [
        { index: 7, isLead: true, intent: 'high', confidence: 1, reason: '越界索引' },
        { index: 0, ...none },
        { index: 1, isLead: true, intent: 'high', confidence: 1, reason: '冲突 A' },
        { index: 1, isLead: true, intent: 'medium', confidence: 1, reason: '冲突 B' },
      ];
    },
  });

  assert.equal(batchCalls, 1);
  assert.equal(summary.status, 'done');
  assert.equal(summary.judged, 3, '三条评论都要各判一次');
  assert.equal(summary.batchMissingJudged, 2, '冲突的 index=1 与缺失的 index=2 走单条补判');
  assert.equal(singleCalls, 2);
  assert.equal(summary.leads, 0, '越界 index=7 的 high 不能落到任何评论上');
  assert.equal(repo.listLeads(db).length, 0);
  const rows = repo.listCommentJudgements(db, { taskId: summary.taskId });
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => r.status).sort(),
    ['none', 'none', 'none'],
  );
});

test('拆批重试: 批量先失败、拆小后全部成功，任务仍记为 done', async () => {
  const oldBatch = process.env.HUOKE_BATCH_SIZE;
  process.env.HUOKE_BATCH_SIZE = '4';
  try {
    const db = openDb(':memory:');
    const fixture = {
      videos: [{ id: 'vretry', title: '拆批测试', author: '作者' }],
      comments: [
        { videoId: 'vretry', videoTitle: '拆批测试', author: 'A', text: '这个颜色挺耐看' },
        { videoId: 'vretry', videoTitle: '拆批测试', author: 'B', text: '板材厚度是多少' },
        { videoId: 'vretry', videoTitle: '拆批测试', author: 'C', text: '我先收藏一下' },
        { videoId: 'vretry', videoTitle: '拆批测试', author: 'D', text: '柜门是哑光的吗' },
      ],
    };
    let batchCalls = 0;
    const summary = await runLeadgenTask({
      db,
      keyword: '拆批测试',
      collector: new FixtureCollector(fixture),
      judge: fakeJudge,
      judgeBatch: async ({ items }) => {
        batchCalls++;
        if (batchCalls === 1) throw new Error('模拟整批超时');
        return items.map((it, index) => ({ index, ...fakeJudge(it) }));
      },
    });

    assert.equal(batchCalls, 3, '首次整批失败 + 对半拆成两次');
    assert.equal(summary.batchRetries, 1);
    assert.equal(summary.errors.length, 0, '拆批成功不应留下失败记录');
    assert.equal(summary.status, 'done');
    assert.equal(summary.judged, 4);
    assert.equal(repo.getTask(db, summary.taskId).status, 'done');
  } finally {
    if (oldBatch === undefined) delete process.env.HUOKE_BATCH_SIZE;
    else process.env.HUOKE_BATCH_SIZE = oldBatch;
  }
});
