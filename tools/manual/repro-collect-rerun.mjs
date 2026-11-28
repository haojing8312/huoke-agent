#!/usr/bin/env node
// 阶段 1 的手工复现/验收脚本：全程走 HTTP 入口 + 模拟宿主 + 模拟 AI。
//
//   node test/manual/repro-collect-rerun.mjs
//
// 观察目标：
//   1. 首次提交省略 source 时，实际采集器与落库来源是否一致
//   2. 地区条件、人设展开的业务描述是否进入本次判定与重跑
//   3. 三条待判评论是否一次批提交
//   4. 重跑是否仍使用同类采集器，并记录 rerunOfTaskId
//
// 修复前应看到：来源记为 fixture、地区丢失、业务描述为空、逐条判定、重跑不碰宿主。
// 修复后应全部 PASS。
import { buildFixture, createMockHost } from '../testkit/mock-host.mjs';
import {
  getJson,
  makeTempDir,
  postJson,
  readAiCalls,
  startGateway,
  waitRun,
} from '../testkit/gateway.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const tempDir = makeTempDir('repro');
console.log(`临时目录: ${tempDir}`);

const host = createMockHost({
  videos: buildFixture().videos,
  // 每次采集返回不同文本，避免网关缓存让重跑看起来「没有调用模型」
  commentsForCall: (n) => buildFixture({ runIndex: n }).comments,
});
const { url: hostUrl } = await host.start();
const gw = await startGateway({ tempDir, hostUrl });
console.log(`模拟宿主: ${hostUrl}\n网关: ${gw.url}\n`);

const request = {
  keyword: '全屋定制',
  // 故意省略 source：界面默认实际走宿主，旧实现会把它记成 fixture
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
};

const findTask = async (id) => {
  const r = await getJson(`${gw.url}/api/tasks/list?limit=50`);
  return r.json?.data?.find((t) => t.id === id) || null;
};

try {
  console.log('[1] 首次提交');
  const created = await postJson(`${gw.url}/api/tasks`, request);
  console.log(`  202 runId=${created.json?.runId} source=${created.json?.source}`);
  const first = await waitRun(gw.url, created.json?.runId);
  const s1 = first?.summary || {};
  console.log(
    `  状态=${first?.status} 视频=${s1.videos} 评论=${s1.comments} 判定=${s1.judged} 过滤=${s1.filtered} 线索=${s1.leads} errors=${s1.errors?.length ?? 0}`,
  );
  const taskId = s1.taskId;
  console.log(`  taskId=${taskId}`);

  const saved = (await findTask(taskId))?.params || {};
  console.log('  已保存参数:', JSON.stringify(saved, null, 2));

  const ai1 = readAiCalls(tempDir);
  console.log(
    '  AI 调用:',
    ai1.map((c) => `${c.kind}(${c.count}) business=${JSON.stringify(c.business)}`).join(' | ') || '无',
  );
  console.log(`  宿主采集次数: ${host.calls.length}`);

  check('首次执行命中模拟宿主', host.calls.length === 1, `collect 调用 ${host.calls.length} 次`);
  check(
    '落库来源与实际采集器一致',
    !!saved.source && saved.source !== 'fixture',
    `source=${saved.source}`,
  );
  check(
    '地区条件进入快照',
    JSON.stringify(saved.intentRules?.allowedRegions || []) === JSON.stringify(['宁夏']),
    `allowedRegions=${JSON.stringify(saved.intentRules?.allowedRegions)}`,
  );
  check(
    '人设展开的业务描述进入快照',
    /全屋定制|装修/.test(String(saved.taskConfig?.business || '')),
    `business=${JSON.stringify(saved.taskConfig?.business || '')}`,
  );
  const firstBatch = ai1.filter((c) => c.kind === 'batch');
  check(
    '三条待判评论一次批提交',
    firstBatch.length === 1 && firstBatch[0].count === 3,
    `batch=${firstBatch.length} 条数=${firstBatch[0]?.count ?? '-'}`,
  );
  check(
    '首次模型收到业务描述',
    !!firstBatch[0]?.business && /全屋定制|装修/.test(firstBatch[0].business),
    `business=${JSON.stringify(firstBatch[0]?.business || '')}`,
  );
  check('地区外评论被过滤（2 条）', s1.filtered === 2, `filtered=${s1.filtered}`);

  console.log('\n[2] 按历史参数重跑（与前端一致：先取参数，再提交）');
  const rerunParams = await postJson(`${gw.url}/api/tasks/rerun`, { id: taskId });
  console.log('  取回的参数:', JSON.stringify(rerunParams.json?.params, null, 2));

  const hostBefore = host.calls.length;
  const aiBefore = readAiCalls(tempDir).length;
  const rerunCreated = await postJson(`${gw.url}/api/tasks`, rerunParams.json?.params || {});
  console.log(`  202 runId=${rerunCreated.json?.runId} source=${rerunCreated.json?.source}`);
  const second = await waitRun(gw.url, rerunCreated.json?.runId);
  const s2 = second?.summary || {};
  console.log(
    `  状态=${second?.status} 视频=${s2.videos} 评论=${s2.comments} 判定=${s2.judged} 过滤=${s2.filtered} 线索=${s2.leads} errors=${s2.errors?.length ?? 0}`,
  );
  const ai2 = readAiCalls(tempDir).slice(aiBefore);
  console.log(
    '  AI 调用:',
    ai2.map((c) => `${c.kind}(${c.count}) business=${JSON.stringify(c.business)}`).join(' | ') || '无',
  );
  console.log(`  重跑宿主采集次数: ${host.calls.length - hostBefore}`);
  const rerunSaved = (await findTask(s2.taskId))?.params || {};
  console.log('  重跑保存参数:', JSON.stringify(rerunSaved, null, 2));

  check(
    '重跑仍命中模拟宿主（同类型采集器）',
    host.calls.length - hostBefore === 1,
    `重跑 collect ${host.calls.length - hostBefore} 次`,
  );
  check('重跑保留地区条件', s2.filtered === 2, `filtered=${s2.filtered}`);
  const batch2 = ai2.filter((c) => c.kind === 'batch');
  check(
    '重跑仍一次批提交且业务描述一致',
    batch2.length === 1 && batch2[0].count === 3 && batch2[0].business === firstBatch[0]?.business,
    `batch=${batch2.length} 条数=${batch2[0]?.count ?? '-'}`,
  );
  check(
    '重跑记录 rerunOfTaskId',
    rerunSaved.rerunOfTaskId === taskId,
    `rerunOfTaskId=${rerunSaved.rerunOfTaskId}`,
  );
} catch (err) {
  console.error('\n执行失败:', err.stack || err.message);
  results.push({ name: '脚本执行', ok: false, detail: err.message });
} finally {
  await gw.stop();
  await host.close();
}

const failed = results.filter((r) => !r.ok);
console.log(
  `\n汇总: ${results.length - failed.length}/${results.length} 通过${failed.length ? `，${failed.length} 项未通过` : ''}`,
);
process.exitCode = failed.length ? 1 : 0;
