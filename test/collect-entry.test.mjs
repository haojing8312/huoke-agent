// HTTP 入口验收：真实网关 + 模拟宿主 + 模拟 AI CLI。
//
// 覆盖阶段 1 的交付证据：
//   1. 首次与历史重跑命中同类采集器，地区条件不丢
//   2. 人设展开的业务描述抵达模型，首跑与重跑一致
//   3. 三条待判评论一次批提交
//   4. 批量缺项只补缺项
//   5. 显式 fixture 来源与自定义夹具可重放
//   6. 参数校验返回 400
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFixture, createMockHost } from '../tools/testkit/mock-host.mjs';
import {
  getJson,
  makeTempDir,
  postJson,
  readAiCalls,
  startGateway,
  waitRun,
} from '../tools/testkit/gateway.mjs';

let tempDir;
let host;
let gw;

before(async () => {
  tempDir = makeTempDir('entry');
  host = createMockHost({
    videos: buildFixture().videos,
    // 每次采集换一套文本，避免网关缓存让重跑「看起来没调模型」
    commentsForCall: (n) => buildFixture({ runIndex: n }).comments,
  });
  const { url } = await host.start();
  gw = await startGateway({ tempDir, hostUrl: url });
});

after(async () => {
  await gw?.stop();
  await host?.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* 临时目录可能仍被占用，留在 .tmp 里不影响 */
  }
});

async function startRun(body) {
  const r = await postJson(`${gw.url}/api/tasks`, body);
  assert.equal(r.status, 202, `提交应返回 202，实际 ${r.status}: ${JSON.stringify(r.json)}`);
  return r.json;
}

async function findTask(id) {
  const r = await getJson(`${gw.url}/api/tasks/list?limit=50`);
  return r.json?.data?.find((t) => t.id === id) || null;
}

test('新建 → 重跑：来源、地区、人设业务描述一致，三条评论一次批提交', async () => {
  const hostBefore = host.calls.length;
  const aiBefore = readAiCalls(tempDir).length;

  const created = await startRun({
    keyword: '全屋定制',
    // 故意省略 source：产品默认实际走宿主，旧实现会把它记成 fixture
    maxVideos: 1,
    maxComments: 50,
    allowedRegions: ['宁夏'],
    taskConfig: {
      personaId: 'persona_builtin_renovation',
      videoMin: 1,
      videoMax: 1,
      maxCommentsPerVideo: 50,
      commentTimeFilter: 'all',
      searchVideoTimeFilter: 'all',
    },
  });
  assert.equal(created.source, 'electron');

  const first = await waitRun(gw.url, created.runId);
  const s1 = first?.summary || {};
  assert.equal(first.status, 'done');
  assert.equal(s1.videos, 1);
  assert.equal(s1.comments, 5, '宿主返回 5 条：3 条地区内、2 条地区外');
  assert.equal(s1.filtered, 2, '地区外评论被前置过滤');
  assert.equal(s1.judged, 3);
  assert.equal(host.calls.length - hostBefore, 1, '首次执行应命中模拟宿主');

  const task = await findTask(s1.taskId);
  assert.equal(task.params.source, 'electron', '落库来源与实际采集器一致');
  assert.deepEqual(task.params.intentRules.allowedRegions, ['宁夏']);
  assert.match(task.params.taskConfig.business, /全屋定制设计师/, '人设已展开成业务描述');
  assert.equal(task.paramsCompleteness.complete, true);

  const ai1 = readAiCalls(tempDir).slice(aiBefore);
  const batches1 = ai1.filter((c) => c.kind === 'batch');
  assert.equal(batches1.length, 1, '三条待判评论一次批提交');
  assert.equal(batches1[0].count, 3);
  assert.match(batches1[0].business, /全屋定制设计师/, '模型收到业务描述');
  assert.equal(batches1[0].keyword, '全屋定制', '批量输入带上搜索关键词');
  assert.equal(batches1[0].promptKeyword, '全屋定制', '批量提示词正文带上搜索关键词');
  assert.equal(ai1.filter((c) => c.kind === 'single').length, 0, '不应退回逐条判定');

  // 重跑：与前端一致，先读参数再提交
  const rerunParams = await postJson(`${gw.url}/api/tasks/rerun`, { id: s1.taskId });
  assert.equal(rerunParams.status, 200);
  assert.equal(rerunParams.json.paramsCompleteness.complete, true);
  assert.equal(rerunParams.json.params.rerunOfTaskId, s1.taskId);

  const hostBefore2 = host.calls.length;
  const aiBefore2 = readAiCalls(tempDir).length;
  const rerun = await startRun(rerunParams.json.params);
  const second = await waitRun(gw.url, rerun.runId);
  const s2 = second.summary || {};

  assert.equal(second.status, 'done');
  assert.equal(host.calls.length - hostBefore2, 1, '重跑仍用宿主采集，而不是夹具');
  assert.equal(s2.filtered, 2, '重跑保留地区条件');
  assert.equal(s2.judged, 3);

  const ai2 = readAiCalls(tempDir).slice(aiBefore2);
  const batches2 = ai2.filter((c) => c.kind === 'batch');
  assert.equal(batches2.length, 1);
  assert.equal(batches2[0].count, 3);
  assert.equal(batches2[0].business, batches1[0].business, '首跑与重跑发给模型的业务描述一致');

  const rerunTask = await findTask(s2.taskId);
  assert.equal(rerunTask.params.rerunOfTaskId, s1.taskId);
  assert.equal(rerunTask.params.source, 'electron');
  assert.deepEqual(rerunTask.params.intentRules.allowedRegions, ['宁夏']);
});

test('批量缺项：只补缺的那一条，不重判整批', async () => {
  const aiBefore = readAiCalls(tempDir).length;

  const created = await startRun({
    keyword: '缺项补判',
    maxVideos: 1,
    maxComments: 50,
    allowedRegions: ['宁夏'],
    taskConfig: {
      // 模拟 CLI 看到这段业务描述会故意少返回一条
      business: '缺项补判业务：全屋定制',
      videoMin: 1,
      videoMax: 1,
      commentTimeFilter: 'all',
      searchVideoTimeFilter: 'all',
    },
  });
  const finished = await waitRun(gw.url, created.runId);
  const s = finished.summary || {};

  assert.equal(finished.status, 'done');
  assert.equal(s.judged, 3, '三条都要有判定结果');
  assert.equal(s.batchCalls, 1, '整批只提交一次');
  assert.equal(s.batchMissingJudged, 1, '只补判缺的一条');

  const calls = readAiCalls(tempDir).slice(aiBefore);
  const batches = calls.filter((c) => c.kind === 'batch');
  const singles = calls.filter((c) => c.kind === 'single');
  assert.equal(batches.length, 1);
  assert.equal(batches[0].count, 3);
  assert.equal(singles.length, 1, '缺项走单条补判，未重发整批');
});

test('显式 fixture 来源：不碰宿主，自定义夹具随快照重放', async () => {
  const fixture = {
    videos: [{ id: 'fv1', title: '夹具：全屋定制', author: '夹具作者' }],
    comments: [{ videoId: 'fv1', videoTitle: '夹具：全屋定制', author: '夹具客户', text: '这个方案怎么落地' }],
  };
  const hostBefore = host.calls.length;

  const created = await startRun({ keyword: '夹具来源', source: 'fixture', fixture, maxVideos: 1 });
  assert.equal(created.source, 'fixture');
  const first = await waitRun(gw.url, created.runId);
  assert.equal(first.status, 'done');
  assert.equal(first.summary.judged, 1);
  assert.equal(host.calls.length, hostBefore, 'fixture 来源不应调用宿主');

  const task = await findTask(first.summary.taskId);
  assert.equal(task.params.version, 1);
  assert.deepEqual(task.params.fixture, fixture, '夹具内容随快照保存');

  const rerunParams = await postJson(`${gw.url}/api/tasks/rerun`, { id: first.summary.taskId });
  const rerun = await startRun(rerunParams.json.params);
  const second = await waitRun(gw.url, rerun.runId);
  assert.equal(second.status, 'done');
  assert.equal(host.calls.length, hostBefore, '重跑夹具仍不调用宿主');
  assert.equal(second.summary.judged, 1);

  const rerunTask = await findTask(second.summary.taskId);
  assert.equal(rerunTask.params.source, 'fixture');
  assert.deepEqual(rerunTask.params.fixture, fixture);
});

test('人设附加提示：传入模型并写入快照；按 ID 重跑保留空业务描述与提示', async () => {
  const personaId = 'persona_audit_prompt';
  const personaPrompt = '附加提示：只服务宁夏本地，外地客户不算线索';
  const savedPersona = await postJson(`${gw.url}/api/personas`, {
    id: personaId,
    name: '附加提示测试人设',
    identity: '',
    goal: '',
    style: '',
    prompt: personaPrompt,
  });
  assert.equal(savedPersona.status, 200);

  const aiBefore = readAiCalls(tempDir).length;
  const created = await startRun({
    keyword: '人设附加提示',
    maxVideos: 1,
    maxComments: 50,
    allowedRegions: ['宁夏'],
    taskConfig: {
      personaId,
      videoMin: 1,
      videoMax: 1,
      maxCommentsPerVideo: 50,
      commentTimeFilter: 'all',
      searchVideoTimeFilter: 'all',
    },
  });
  const first = await waitRun(gw.url, created.runId);
  const s1 = first.summary || {};
  assert.equal(first.status, 'done');
  assert.equal(s1.filtered, 2);
  assert.equal(s1.judged, 3);

  const ai1 = readAiCalls(tempDir).slice(aiBefore).filter((c) => c.kind === 'batch');
  assert.equal(ai1.length, 1);
  assert.equal(ai1[0].business, '', '人设没有业务信息时业务描述就是空');
  assert.equal(ai1[0].personaPrompt, personaPrompt, '模型收到人设附加提示');

  const task = await findTask(s1.taskId);
  assert.equal(task.params.business, '');
  assert.equal(task.params.personaPrompt, personaPrompt, '快照保存人设附加提示');
  assert.equal(task.params.taskConfig.personaPrompt, personaPrompt);

  // 与页面一致：只传 id + start，不在前端回传整份参数
  const hostBefore = host.calls.length;
  const aiBefore2 = readAiCalls(tempDir).length;
  const rerun = await postJson(`${gw.url}/api/tasks/rerun`, { id: s1.taskId, start: true });
  assert.equal(rerun.status, 202, JSON.stringify(rerun.json));
  assert.ok(rerun.json.runId);
  assert.equal(rerun.json.keyword, '人设附加提示');

  const second = await waitRun(gw.url, rerun.json.runId);
  const s2 = second.summary || {};
  assert.equal(second.status, 'done');
  assert.equal(host.calls.length - hostBefore, 1, '按 ID 重跑仍走宿主');
  assert.equal(s2.filtered, 2);
  assert.equal(s2.judged, 3);

  const ai2 = readAiCalls(tempDir).slice(aiBefore2).filter((c) => c.kind === 'batch');
  assert.equal(ai2.length, 1);
  assert.equal(ai2[0].business, '', '重跑保留已存的空业务描述，不重新展开人设');
  assert.equal(ai2[0].personaPrompt, personaPrompt, '重跑沿用快照里的附加提示');

  const rerunTask = await findTask(s2.taskId);
  assert.equal(rerunTask.params.rerunOfTaskId, s1.taskId);
  assert.equal(rerunTask.params.business, '');
  assert.equal(rerunTask.params.personaPrompt, personaPrompt);
});

test('按 ID 重跑：接近 1MB 请求体上限的夹具不再从前端回传', async () => {
  const comments = [];
  let bytes = 0;
  const baseText = '这是大夹具评论，用来验证接近请求体上限时按 ID 重跑。';
  while (bytes < 880_000 && comments.length < 4000) {
    const i = comments.length;
    const c = {
      videoId: 'vbig',
      videoTitle: '大夹具视频',
      author: `大夹具作者${i}`,
      text: baseText.repeat(6),
      secUid: `SEC_BIG_${i}`,
      ipLocation: '浙江杭州',
    };
    const size = Buffer.byteLength(JSON.stringify(c), 'utf8') + 1;
    if (bytes + size > 880_000) break;
    bytes += size;
    comments.push(c);
  }

  const fixture = {
    videos: [{ id: 'vbig', title: '大夹具视频', author: '大夹具作者', url: 'https://www.douyin.com/video/vbig' }],
    comments,
  };
  const body = {
    keyword: '大夹具重跑',
    source: 'fixture',
    fixture,
    maxVideos: 1,
    maxComments: 2000,
    allowedRegions: ['宁夏'],
    taskConfig: {
      videoMin: 1,
      videoMax: 1,
      maxCommentsPerVideo: 200,
      commentTimeFilter: 'all',
      searchVideoTimeFilter: 'all',
    },
  };
  const bodyBytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
  assert.ok(bodyBytes > 800_000, `夹具应接近上限，实际 ${bodyBytes} 字节`);
  assert.ok(bodyBytes < 1_000_000, `首个请求体必须在 1MB 限制内，实际 ${bodyBytes} 字节`);

  const hostBefore = host.calls.length;
  const created = await startRun(body);
  const first = await waitRun(gw.url, created.runId);
  assert.equal(first.status, 'done');
  assert.equal(first.summary.comments, comments.length);
  assert.equal(first.summary.judged, 0, '外地评论全部被地区规则过滤');
  assert.equal(host.calls.length, hostBefore, 'fixture 来源不碰宿主');

  const task = await findTask(first.summary.taskId);
  assert.equal(task.params.fixture.comments.length, comments.length, '大夹具完整写入快照');

  const rerun = await postJson(`${gw.url}/api/tasks/rerun`, { id: first.summary.taskId, start: true });
  assert.equal(rerun.status, 202, JSON.stringify(rerun.json));
  assert.equal(rerun.json.source, 'fixture');

  const second = await waitRun(gw.url, rerun.json.runId);
  assert.equal(second.status, 'done');
  assert.equal(second.summary.comments, comments.length);
  assert.equal(host.calls.length, hostBefore, '重跑仍不碰宿主');
  const rerunTask = await findTask(second.summary.taskId);
  assert.equal(rerunTask.params.fixture.comments.length, comments.length);
});

test('参数校验：缺关键词与非法数据源返回 400', async () => {
  const noKeyword = await postJson(`${gw.url}/api/tasks`, { source: 'electron' });
  assert.equal(noKeyword.status, 400);
  assert.equal(noKeyword.json.error.code, 'KEYWORD_REQUIRED');

  const badSource = await postJson(`${gw.url}/api/tasks`, { keyword: 'x', source: 'browser' });
  assert.equal(badSource.status, 400);
  assert.equal(badSource.json.error.code, 'BAD_SOURCE');
});
