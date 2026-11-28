// 存储层测试：全部使用内存库，秒级完成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, applySchema, tableNames, schemaVersion } from '../src/store/db.mjs';
import * as repo from '../src/store/repo.mjs';

const mem = () => openDb(':memory:');

test('建表：还原的 16 张表全部存在', () => {
  const db = mem();
  const names = tableNames(db);
  const expected = [
    'accounts', 'ai_agent_state', 'ai_agents', 'dm_templates', 'entity_leadgen_leads', 'entity_leadgen_tasks',
    'leadgen_task_video_comments', 'leads', 'monitor_notified_keys', 'monitor_task_cycles',
    'monitor_task_matches', 'monitor_task_video_comments', 'processed_videos',
    'self_warmup_events', 'sys_kv', 'sys_migrations',
  ];
  for (const t of expected) assert.ok(names.includes(t), `缺少表 ${t}`);
  assert.equal(names.length, expected.length);
});

test('schema 版本记录且 applySchema 幂等', () => {
  const db = mem();
  assert.ok(schemaVersion(db).some((n) => n.startsWith('schema_v')));
  applySchema(db); // 再来一次不应抛错
  const n = db.prepare('SELECT COUNT(*) AS n FROM sys_migrations').get().n;
  assert.equal(n, 1, '重复 applySchema 不应产生重复迁移记录');
});

test('accounts: 新增后更新（同 id 不产生两条）', () => {
  const db = mem();
  const a = repo.upsertAccount(db, { id: 'acc1', name: '主号', nickname: '阿泽' });
  assert.equal(a.created, true);

  const b = repo.upsertAccount(db, { id: 'acc1', name: '主号', nickname: '阿泽改', cookie: 'c=1' });
  assert.equal(b.created, false);

  const rows = repo.listAccounts(db);
  assert.equal(rows.length, 1);
  assert.equal(repo.getAccount(db, 'acc1').nickname, '阿泽改');
  assert.equal(repo.getAccount(db, 'acc1').cookie, 'c=1');
});

test('任务: 创建 → 结束', () => {
  const db = mem();
  const id = repo.createTask(db, { name: '起号采集' });
  const t = repo.getTask(db, id);
  assert.equal(t.status, 'running');
  assert.ok(t.started_at > 0);

  repo.finishTask(db, id, 'done', '采集完成');
  const t2 = repo.getTask(db, id);
  assert.equal(t2.status, 'done');
  assert.equal(t2.end_reason, '采集完成');
  assert.ok(t2.ended_at >= t2.started_at);
});

test('评论判定: 同一条评论重复写入只保留一行且内容更新', () => {
  const db = mem();
  const taskId = repo.createTask(db, { name: 't' });
  const comment = { author: '小王', text: '怎么卖？' };

  const id1 = repo.addCommentJudgement(db, {
    taskId,
    comment,
    videoId: 'v1',
    verdict: { intent: 'high', reason: '询问价格' },
  });
  const id2 = repo.addCommentJudgement(db, {
    taskId,
    comment,
    videoId: 'v1',
    verdict: { intent: 'medium', reason: '修正后判定' },
  });

  assert.equal(id1, id2, '同一评论应得到相同指纹 id');
  const rows = repo.listCommentJudgements(db, { taskId });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'medium');
  assert.equal(rows[0].reason, '修正后判定');

  const byIntent = repo.countByIntent(db, taskId);
  // node:sqlite 返回 null-prototype 对象，展开成普通对象再比较
  assert.deepEqual(
    byIntent.map((r) => ({ ...r })),
    [{ intent: 'medium', n: 1 }],
  );
});

test('线索: sec_uid 唯一索引做幂等', () => {
  const db = mem();
  const first = repo.addLead(db, { nickname: '小王', sec_uid: 'sec_1', content: '多少钱' });
  assert.equal(first.created, true);

  const again = repo.addLead(db, { nickname: '小王', sec_uid: 'sec_1', content: '多少钱' });
  assert.equal(again.created, false, '重复 sec_uid 不应新建');
  assert.equal(again.id, first.id);

  assert.equal(repo.listLeads(db).length, 1);
});

test('线索: sec_uid 为空时可写入多条', () => {
  const db = mem();
  repo.addLead(db, { nickname: 'A', content: 'x' });
  repo.addLead(db, { nickname: 'B', content: 'y' });
  assert.equal(repo.listLeads(db).length, 2, 'NULL sec_uid 不应被唯一索引合并');
});

test('线索: 高意向筛选', () => {
  const db = mem();
  repo.addLead(db, { nickname: '高', sec_uid: 's1', is_high_intention: true });
  repo.addLead(db, { nickname: '低', sec_uid: 's2', is_high_intention: false });
  const hi = repo.listLeads(db, { onlyHighIntention: true });
  assert.equal(hi.length, 1);
  assert.equal(hi[0].nickname, '高');
});

test('视频去重: 标记与查询', () => {
  const db = mem();
  assert.equal(repo.isVideoProcessed(db, 'v9'), false);
  repo.markVideoProcessed(db, { videoId: 'v9', title: '标题', author: '作者', leadCount: 3 });
  assert.equal(repo.isVideoProcessed(db, 'v9'), true);

  repo.markVideoProcessed(db, { videoId: 'v9', title: '标题2', author: '作者', leadCount: 5 });
  const row = db.prepare('SELECT * FROM processed_videos WHERE video_id = ?').get('v9');
  assert.equal(row.title, '标题2');
  assert.equal(row.lead_count, 5);
});

test('KV: 读写与默认值', () => {
  const db = mem();
  assert.equal(repo.kvGet(db, 'missing', 'fallback'), 'fallback');
  repo.kvSet(db, 'cfg', { a: 1 });
  assert.deepEqual(repo.kvGet(db, 'cfg'), { a: 1 });
  repo.kvSet(db, 'cfg', { a: 2 });
  assert.deepEqual(repo.kvGet(db, 'cfg'), { a: 2 });
});

test('看板统计聚合正确', () => {
  const db = mem();
  const taskId = repo.createTask(db, { name: 't' });
  repo.addCommentJudgement(db, { taskId, comment: { author: 'a', text: '1' }, videoId: 'v', verdict: { intent: 'high', reason: 'r' } });
  repo.addCommentJudgement(db, { taskId, comment: { author: 'b', text: '2' }, videoId: 'v', verdict: { intent: 'low', reason: 'r' } });
  repo.addLead(db, { nickname: 'x', sec_uid: 'sx', is_high_intention: true });
  repo.markVideoProcessed(db, { videoId: 'v1' });

  const s = repo.dashboardStats(db);
  assert.equal(s.comments, 2);
  assert.equal(s.leadTotal, 1);
  assert.equal(s.highIntention, 1);
  assert.equal(s.tasks, 1);
  assert.equal(s.videos, 1);
  assert.equal(s.byIntent.length, 2);
});

test('文件库: 落盘后重开数据仍在（WAL 或默认模式）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huoke-store-'));
  const file = path.join(dir, 'test.db');
  try {
    const db1 = openDb(file);
    repo.kvSet(db1, 'persist', { ok: true });
    db1.close();

    const db2 = openDb(file);
    assert.deepEqual(repo.kvGet(db2, 'persist'), { ok: true });
    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
