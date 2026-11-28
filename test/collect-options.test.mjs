// 采集入口配置解析（纯函数）：
// 数据源默认值、人设→业务描述、过滤条件归一化、快照可重放、旧记录兼容。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLECT_OPTIONS_VERSION,
  CollectOptionsError,
  describeParamsCompleteness,
  resolveCollectOptions,
} from '../src/pipeline/collect-options.mjs';

const PERSONAS = [
  {
    id: 'p_reno',
    name: '装修',
    identity: '我是全屋定制设计师',
    goal: '找准备装修的业主',
    style: '专业',
    prompt: '只服务银川本地，外地客户不算线索',
  },
];

test('入口解析: 省略 source 默认 electron，并生成带版本快照', () => {
  const { options, snapshot, completeness } = resolveCollectOptions(
    { keyword: '全屋定制', maxVideos: 1, maxComments: 12 },
    { personas: PERSONAS, env: {} },
  );

  assert.equal(options.source, 'electron');
  assert.equal(snapshot.source, 'electron');
  assert.equal(snapshot.version, COLLECT_OPTIONS_VERSION);
  assert.equal(snapshot.keyword, '全屋定制');
  assert.equal(snapshot.maxVideos, 1);
  assert.equal(snapshot.maxComments, 12);
  assert.equal(options.origin, 'new');
  assert.equal(completeness.complete, true, '新提交生成了完整快照');
});

test('入口解析: 非法数据源与缺关键词按用户输入错误返回', () => {
  assert.throws(
    () => resolveCollectOptions({ keyword: 'x', source: 'browser' }, { env: {} }),
    (err) => err instanceof CollectOptionsError && err.code === 'BAD_SOURCE',
  );
  assert.throws(
    () => resolveCollectOptions({ keyword: '  ' }, { env: {} }),
    (err) => err instanceof CollectOptionsError && err.code === 'KEYWORD_REQUIRED',
  );
});

test('业务描述优先级: 显式 > 人设展开 > 环境变量', () => {
  const explicit = resolveCollectOptions(
    { keyword: 'k', taskConfig: { personaId: 'p_reno', business: '我自己写的业务' } },
    { personas: PERSONAS, env: { HUOKE_BUSINESS: '环境业务' } },
  );
  assert.equal(explicit.options.business, '我自己写的业务');
  assert.equal(explicit.options.businessSource, 'explicit');

  const byPersona = resolveCollectOptions(
    { keyword: 'k', taskConfig: { personaId: 'p_reno' } },
    { personas: PERSONAS, env: { HUOKE_BUSINESS: '环境业务' } },
  );
  assert.match(byPersona.options.business, /全屋定制设计师/);
  assert.equal(byPersona.options.businessSource, 'persona');
  assert.equal(byPersona.snapshot.taskConfig.business, byPersona.options.business);
  assert.equal(byPersona.snapshot.taskConfig.personaId, 'p_reno');

  const byEnv = resolveCollectOptions(
    { keyword: 'k', taskConfig: {} },
    { personas: PERSONAS, env: { HUOKE_BUSINESS: '环境业务' } },
  );
  assert.equal(byEnv.options.business, '环境业务');
  assert.equal(byEnv.options.businessSource, 'env');
});

test('过滤条件: 地区 / 排除词 / 排除作者 / 匹配模式都进快照', () => {
  const { snapshot } = resolveCollectOptions(
    {
      keyword: 'k',
      matchMode: 'keyword',
      intentionKeywords: '多少钱，怎么联系',
      excludedKeywords: '招聘,代理',
      excludeAuthor: true,
      allowedRegions: '宁夏，银川',
    },
    { env: {} },
  );

  assert.equal(snapshot.intentRules.matchMode, 'keyword');
  assert.deepEqual(snapshot.intentRules.intentionKeywords, ['多少钱', '怎么联系']);
  assert.deepEqual(snapshot.intentRules.excludedKeywords, ['招聘', '代理']);
  assert.equal(snapshot.intentRules.excludeAuthor, true);
  assert.deepEqual(snapshot.intentRules.allowedRegions, ['宁夏', '银川']);
  assert.equal(snapshot.taskConfig.commentIntentMatchMode, 'keyword');
});

test('快照重放: 同一份快照解析出的来源、地区、业务描述完全一致', () => {
  const first = resolveCollectOptions(
    {
      keyword: '全屋定制',
      maxVideos: 2,
      maxComments: 30,
      allowedRegions: ['宁夏'],
      taskConfig: { personaId: 'p_reno', commentTimeFilter: 'all', videoMin: 1, videoMax: 2 },
    },
    { personas: PERSONAS, env: {} },
  );

  const replay = resolveCollectOptions(
    { ...first.snapshot, rerunOfTaskId: 'task_1' },
    // 故意给一个不同的环境变量：重跑不读 env，业务描述不应被改
    { personas: PERSONAS, env: { HUOKE_BUSINESS: '换了个环境业务', HUOKE_ALLOWED_REGIONS: '广东' } },
  );

  assert.equal(replay.options.origin, 'rerun');
  assert.equal(replay.options.source, first.options.source);
  assert.equal(replay.options.business, first.options.business);
  assert.equal(replay.options.businessSource, 'snapshot');
  assert.deepEqual(replay.options.intentRules.allowedRegions, ['宁夏']);
  assert.equal(replay.options.maxVideos, 2);
  assert.equal(replay.options.maxComments, 30);
  assert.equal(replay.snapshot.rerunOfTaskId, 'task_1');
  assert.equal(replay.snapshot.createdAt, first.snapshot.createdAt);
  assert.equal(replay.completeness.complete, true);
});

test('旧记录: 无法还原的字段如实标出，重跑沿用已存来源', () => {
  const legacy = {
    keyword: '起号',
    source: 'fixture',
    maxVideos: 0,
    maxComments: 50,
    taskConfig: { videoMin: 50, videoMax: 60, business: '' },
    matchMode: 'ai',
    intentionKeywords: [],
    excludedKeywords: [],
    taskName: '采集:起号',
  };

  const completeness = describeParamsCompleteness(legacy);
  assert.equal(completeness.complete, false);
  assert.equal(completeness.legacy, true);
  assert.ok(completeness.warnings.some((w) => w.includes('fixture')));
  assert.ok(completeness.warnings.some((w) => w.includes('地区')));

  const { options } = resolveCollectOptions(
    { ...legacy, rerunOfTaskId: 'task_old' },
    { env: { HUOKE_ALLOWED_REGIONS: '宁夏', HUOKE_BUSINESS: '不该生效的业务' } },
  );
  assert.equal(options.origin, 'rerun');
  assert.equal(options.source, 'fixture', '重跑沿用旧记录里已存的来源');
  assert.deepEqual(options.intentRules.allowedRegions, [], '重跑不读环境变量补缺失字段');
  assert.equal(options.business, '', '旧记录没有业务描述，不猜');
  assert.equal(options.rerunOfTaskId, 'task_old');
});

test('旧记录: 无法识别的来源回落默认来源，并保留告警', () => {
  const legacy = { keyword: 'k', source: 'auto', taskConfig: {} };
  const { options, completeness } = resolveCollectOptions(
    { ...legacy, rerunOfTaskId: 'task_auto' },
    { env: {} },
  );
  assert.equal(options.source, 'electron');
  assert.ok(completeness.warnings.some((w) => w.includes('auto')));

  // 新提交仍然拒绝非法来源
  assert.throws(
    () => resolveCollectOptions({ keyword: 'k', source: 'auto' }, { env: {} }),
    (err) => err.code === 'BAD_SOURCE',
  );
});

test('缺省值: 视频数 0 表示用区间，评论上限沿用 50', () => {
  const { options } = resolveCollectOptions({ keyword: 'k' }, { env: {} });
  assert.equal(options.maxVideos, 0);
  assert.equal(options.maxComments, 50);
  assert.equal(options.maxAgeDays, 0);
});

test('自定义夹具: 内容写进快照，重跑不依赖原文件', () => {
  const fixture = {
    videos: [{ id: 'fv1', title: '夹具视频', author: '作者' }],
    comments: [{ videoId: 'fv1', videoTitle: '夹具视频', author: 'A', text: '这个怎么落地' }],
  };
  const first = resolveCollectOptions(
    { keyword: 'k', source: 'fixture', fixture },
    { env: {} },
  );
  const replay = resolveCollectOptions(first.snapshot, { env: {} });
  assert.deepEqual(replay.options.fixture, fixture);
  assert.equal(replay.snapshot.source, 'fixture');
});

test('旧入口行为: 省略意向词不套任务配置默认词，清空评论上限回落 50', () => {
  const omitted = resolveCollectOptions(
    { keyword: 'k', matchMode: 'keyword' },
    { env: {} },
  );
  assert.deepEqual(omitted.options.intentRules.intentionKeywords, [], '省略意向词 = 不额外限制');
  assert.deepEqual(omitted.snapshot.intentRules.intentionKeywords, []);

  const fromEnv = resolveCollectOptions(
    { keyword: 'k', matchMode: 'keyword' },
    { env: { HUOKE_INTENTION_KEYWORDS: '多少钱，怎么联系' } },
  );
  assert.deepEqual(fromEnv.options.intentRules.intentionKeywords, ['多少钱', '怎么联系'], '省略时仍读环境变量');

  const cleared = resolveCollectOptions(
    { keyword: 'k', matchMode: 'keyword', intentionKeywords: '' },
    { env: { HUOKE_INTENTION_KEYWORDS: '多少钱' } },
  );
  assert.deepEqual(cleared.options.intentRules.intentionKeywords, [], '显式清空不读环境变量');

  for (const value of [undefined, '', null, 0, 'abc']) {
    const { options } = resolveCollectOptions({ keyword: 'k', maxComments: value }, { env: {} });
    assert.equal(options.maxComments, 50, `maxComments=${JSON.stringify(value)} 应回落到 50`);
  }
  const twelve = resolveCollectOptions({ keyword: 'k', maxComments: 12 }, { env: {} });
  assert.equal(twelve.options.maxComments, 12);
});

test('人设附加提示: 新任务传给模型并写入快照', () => {
  const explicit = resolveCollectOptions(
    {
      keyword: 'k',
      taskConfig: { personaId: 'p_reno', business: '我自己写的业务' },
    },
    { personas: PERSONAS, env: {} },
  );
  assert.equal(explicit.options.business, '我自己写的业务');
  assert.equal(
    explicit.options.personaPrompt,
    '只服务银川本地，外地客户不算线索',
    '显式业务描述不会吞掉人设附加提示',
  );
  assert.equal(explicit.snapshot.personaPrompt, explicit.options.personaPrompt);
  assert.equal(explicit.snapshot.taskConfig.personaPrompt, explicit.options.personaPrompt);

  const byPersona = resolveCollectOptions(
    { keyword: 'k', taskConfig: { personaId: 'p_reno' } },
    { personas: PERSONAS, env: {} },
  );
  assert.equal(byPersona.options.personaPrompt, explicit.options.personaPrompt);
});

test('重跑: 已存的空业务描述原样保留，不被当前人设重新展开', () => {
  const snapshot = {
    version: COLLECT_OPTIONS_VERSION,
    keyword: 'k',
    source: 'electron',
    maxVideos: 0,
    maxComments: 50,
    maxAgeDays: 0,
    taskConfig: { business: '', personaId: 'p_reno' },
    intentRules: { matchMode: 'ai', intentionKeywords: [], excludedKeywords: [], excludeAuthor: false, allowedRegions: [] },
    personaId: 'p_reno',
    // 创建时的人设提示，与当前 PERSONAS 里的文案故意不同
    personaPrompt: '创建时的附加提示：只接宁夏单',
    business: '',
    businessSource: 'snapshot-empty',
    taskName: '采集:k',
  };
  const replay = resolveCollectOptions(
    { ...snapshot, rerunOfTaskId: 'task_empty' },
    { personas: PERSONAS, env: { HUOKE_BUSINESS: '不该生效的环境业务' } },
  );

  assert.equal(replay.options.business, '', '已存的空业务描述必须保留');
  assert.equal(replay.options.businessSource, 'snapshot-empty');
  assert.equal(replay.options.personaPrompt, '创建时的附加提示：只接宁夏单', '重跑用快照里的提示，不读当前人设');
  assert.equal(replay.snapshot.business, '');
  assert.equal(replay.snapshot.personaPrompt, '创建时的附加提示：只接宁夏单');
  assert.equal(replay.snapshot.taskConfig.business, '');
});

