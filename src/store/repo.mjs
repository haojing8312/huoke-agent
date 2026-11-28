// 仓储层：垂直切片（搜索 → 采集评论 → AI 判定 → 入库 → 看板）所需的读写。
import crypto from 'node:crypto';

export const now = () => Date.now();
const uuid = () => crypto.randomUUID();

/** 稳定指纹：用于评论/线索的幂等写入。 */
export function fingerprint(...parts) {
  return crypto.createHash('sha1').update(parts.map((p) => (p ?? '').toString()).join('\u0001')).digest('hex');
}

// ─────────────────────────── 账号 ───────────────────────────

export function upsertAccount(db, acc) {
  const ts = now();
  const id = acc.id || uuid();
  const existing = db.prepare('SELECT id, created_at FROM accounts WHERE id = ?').get(id);
  const raw = JSON.stringify(acc.raw_data ?? acc);
  if (existing) {
    db.prepare(
      `UPDATE accounts SET platform=?, name=?, nickname=?, avatar=?, cookie=?, fingerprintSeed=?,
       fingerprintPolicy=?, updated_at=?, raw_data=? WHERE id=?`,
    ).run(
      acc.platform ?? 'douyin',
      acc.name ?? null,
      acc.nickname ?? null,
      acc.avatar ?? null,
      acc.cookie ?? null,
      acc.fingerprintSeed ?? null,
      acc.fingerprintPolicy ?? null,
      ts,
      raw,
      id,
    );
    return { id, created: false };
  }
  db.prepare(
    `INSERT INTO accounts (id, platform, name, nickname, avatar, cookie, fingerprintSeed,
     fingerprintPolicy, created_at, updated_at, raw_data) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    acc.platform ?? 'douyin',
    acc.name ?? null,
    acc.nickname ?? null,
    acc.avatar ?? null,
    acc.cookie ?? null,
    acc.fingerprintSeed ?? null,
    acc.fingerprintPolicy ?? null,
    ts,
    ts,
    raw,
  );
  return { id, created: true };
}

export function getAccount(db, id) {
  return db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
}

export function listAccounts(db) {
  return db.prepare('SELECT id, platform, name, nickname, updated_at FROM accounts ORDER BY updated_at DESC').all();
}

// ─────────────────────────── 任务 ───────────────────────────

export function createTask(db, { id = uuid(), name, status = 'running', remark = '', params = null }) {
  const ts = now();
  // raw_data 里存任务参数，用于「重跑」时还原一模一样的配置
  db.prepare(
    `INSERT INTO entity_leadgen_tasks (id, name, status, created_at, started_at, updated_at, remark, raw_data)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(id, name, status, ts, ts, ts, remark, JSON.stringify({ name, remark, params }));
  return id;
}

/** 任务列表（带参数），供「历史任务 / 重跑」使用。 */
export function listTasks(db, { limit = 50 } = {}) {
  return db
    .prepare(
      `SELECT id, name, status, created_at, started_at, ended_at, end_reason, remark, raw_data
       FROM entity_leadgen_tasks ORDER BY created_at DESC LIMIT ?`,
    )
    .all(Number(limit) || 50)
    .map((r) => {
      let raw = {};
      try {
        raw = JSON.parse(r.raw_data || '{}');
      } catch {
        raw = {};
      }
      return {
        id: r.id,
        name: r.name,
        status: r.status,
        createdAt: r.created_at,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        endReason: r.end_reason,
        remark: r.remark,
        params: raw?.params || null,
      };
    });
}

/** 取一个任务的参数（重跑用）。 */
export function getTaskParams(db, id) {
  const row = db.prepare('SELECT raw_data FROM entity_leadgen_tasks WHERE id = ?').get(String(id));
  if (!row) return null;
  try {
    return JSON.parse(row.raw_data || '{}')?.params || null;
  } catch {
    return null;
  }
}

export function finishTask(db, id, status = 'done', endReason = '') {
  db.prepare(
    'UPDATE entity_leadgen_tasks SET status=?, ended_at=?, updated_at=?, end_reason=? WHERE id=?',
  ).run(status, now(), now(), endReason, id);
}

export function getTask(db, id) {
  return db.prepare('SELECT * FROM entity_leadgen_tasks WHERE id = ?').get(id);
}

// ─────────────────────────── 评论判定 ───────────────────────────

/**
 * 记录一条评论的 AI 判定结果。
 * 原版该表语义：status = 判定结果，reason = 判定依据，raw_data = 原始证据。
 */
export function addCommentJudgement(db, { taskId, accountId, comment, verdict, videoId, raw }) {
  const id = fingerprint(taskId, videoId, comment.author, comment.text);
  const ts = now();
  const payload = JSON.stringify({ comment, verdict, videoId, ...(raw ? { raw } : {}) });
  db.prepare(
    `INSERT INTO leadgen_task_video_comments (id, task_id, ts, account_id, status, reason, raw_data)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, reason=excluded.reason, raw_data=excluded.raw_data`,
  ).run(id, taskId, ts, accountId ?? null, verdict.intent, verdict.reason ?? '', payload);
  return id;
}

export function listCommentJudgements(db, { taskId, limit = 50 } = {}) {
  if (taskId) {
    return db
      .prepare(
        'SELECT * FROM leadgen_task_video_comments WHERE task_id = ? ORDER BY ts DESC LIMIT ?',
      )
      .all(taskId, limit);
  }
  return db.prepare('SELECT * FROM leadgen_task_video_comments ORDER BY ts DESC LIMIT ?').all(limit);
}

export function countByIntent(db, taskId) {
  return db
    .prepare(
      'SELECT status AS intent, COUNT(*) AS n FROM leadgen_task_video_comments WHERE task_id = ? GROUP BY status',
    )
    .all(taskId);
}

// ─────────────────────────── 线索 ───────────────────────────

/**
 * 写入线索。leads.sec_uid 上有唯一索引，用它做幂等键。
 * 返回 { id, created }。
 */
export function addLead(db, lead) {
  const id = lead.id || uuid();
  const ts = lead.captured_at || now();
  const raw = JSON.stringify(lead.raw_data ?? lead);

  if (lead.sec_uid) {
    const exist = db.prepare('SELECT id FROM leads WHERE sec_uid = ?').get(lead.sec_uid);
    if (exist) return { id: exist.id, created: false };
  }

  db.prepare(
    `INSERT INTO leads (id, lead_user_id, nickname, video_id, video_title, account_id, content,
     captured_at, raw_data, is_high_intention, lead_kind, entry_source, search_keyword,
     account_name, location, sec_uid, last_batch_follow_result)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    lead.lead_user_id ?? null,
    lead.nickname ?? null,
    lead.video_id ?? null,
    lead.video_title ?? null,
    lead.account_id ?? null,
    lead.content ?? null,
    ts,
    raw,
    lead.is_high_intention ? 1 : 0,
    lead.lead_kind ?? '',
    lead.entry_source ?? '',
    lead.search_keyword ?? '',
    lead.account_name ?? '',
    lead.location ?? '',
    lead.sec_uid ?? null,
    lead.last_batch_follow_result ?? '',
  );
  return { id, created: true };
}

export function listLeads(db, { limit = 100, onlyHighIntention = false } = {}) {
  const sql = onlyHighIntention
    ? 'SELECT id, nickname, content, video_title, search_keyword, is_high_intention, captured_at, sec_uid FROM leads WHERE is_high_intention = 1 ORDER BY captured_at DESC LIMIT ?'
    : 'SELECT id, nickname, content, video_title, search_keyword, is_high_intention, captured_at, sec_uid FROM leads ORDER BY captured_at DESC LIMIT ?';
  return db.prepare(sql).all(limit);
}

// ─────────────────────────── 视频去重 ───────────────────────────

export function markVideoProcessed(db, { videoId, title, author, leadCount = 0 }) {
  db.prepare(
    `INSERT INTO processed_videos (video_id, title, author, lead_count, updated_at, raw_data)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(video_id) DO UPDATE SET title=excluded.title, author=excluded.author,
       lead_count=excluded.lead_count, updated_at=excluded.updated_at`,
  ).run(videoId, title ?? null, author ?? null, leadCount, now(), JSON.stringify({ videoId, title, author }));
}

export function isVideoProcessed(db, videoId) {
  return !!db.prepare('SELECT 1 AS x FROM processed_videos WHERE video_id = ?').get(videoId);
}

// ─────────────────────────── KV ───────────────────────────

export function kvSet(db, key, value) {
  db.prepare(
    `INSERT INTO sys_kv (key, value, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(key, JSON.stringify(value), now());
}

export function kvGet(db, key, dflt = undefined) {
  const row = db.prepare('SELECT value FROM sys_kv WHERE key = ?').get(key);
  if (!row) return dflt;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

// ─────────────────────────── 看板统计 ───────────────────────────

export function dashboardStats(db) {
  const leadTotal = db.prepare('SELECT COUNT(*) AS n FROM leads').get().n;
  const highIntention = db.prepare('SELECT COUNT(*) AS n FROM leads WHERE is_high_intention = 1').get().n;
  const comments = db.prepare('SELECT COUNT(*) AS n FROM leadgen_task_video_comments').get().n;
  const tasks = db.prepare('SELECT COUNT(*) AS n FROM entity_leadgen_tasks').get().n;
  const videos = db.prepare('SELECT COUNT(*) AS n FROM processed_videos').get().n;
  const byIntent = db
    .prepare('SELECT status AS intent, COUNT(*) AS n FROM leadgen_task_video_comments GROUP BY status ORDER BY n DESC')
    .all();
  return { leadTotal, highIntention, comments, tasks, videos, byIntent };
}

// ── 话术模板 ────────────────────────────────────────────────
export function listDmTemplates(db) {
  return db.prepare('SELECT * FROM dm_templates ORDER BY updated_at DESC').all();
}

export function saveDmTemplate(db, { id, name, text }) {
  const now = Date.now();
  const tid = id || uuid();
  const exist = db.prepare('SELECT id FROM dm_templates WHERE id = ?').get(tid);
  if (exist) {
    db.prepare('UPDATE dm_templates SET name = ?, text = ?, updated_at = ? WHERE id = ?').run(
      String(name || '').trim() || '未命名',
      String(text || ''),
      now,
      tid,
    );
  } else {
    db.prepare(
      'INSERT INTO dm_templates (id, name, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(tid, String(name || '').trim() || '未命名', String(text || ''), now, now);
  }
  return db.prepare('SELECT * FROM dm_templates WHERE id = ?').get(tid);
}

export function deleteDmTemplate(db, id) {
  const r = db.prepare('DELETE FROM dm_templates WHERE id = ?').run(String(id));
  return r.changes > 0;
}

// ── 线索详情（含判定理由与触达历史）────────────────────────────
export function getLeadDetail(db, id) {
  const row = db.prepare('SELECT * FROM leads WHERE id = ?').get(String(id));
  if (!row) return null;

  let raw = null;
  try {
    raw = row.raw_data ? JSON.parse(row.raw_data) : null;
  } catch {
    raw = null;
  }

  let outreach = [];
  try {
    outreach = db
      .prepare(
        `SELECT id, channel, status, code, reason, text, sent_at
         FROM outreach_log
         WHERE lead_id = ? OR (sec_uid IS NOT NULL AND sec_uid != '' AND sec_uid = ?)
         ORDER BY sent_at DESC LIMIT 20`,
      )
      .all(row.id, row.sec_uid || '');
  } catch {
    outreach = [];
  }

  return {
    lead: {
      ...row,
      raw_data: undefined,
      is_high_intention: !!row.is_high_intention,
    },
    verdict: raw?.verdict || null,
    comment: raw?.comment || null,
    outreach,
  };
}

/** 把本次运行的 summary 合并进任务 raw_data，重启后仍可回看。 */
export function saveTaskSummary(db, id, summary) {
  const row = db.prepare('SELECT raw_data FROM entity_leadgen_tasks WHERE id = ?').get(String(id));
  if (!row) return false;
  let raw = {};
  try {
    raw = JSON.parse(row.raw_data || '{}');
  } catch {
    raw = {};
  }
  raw.summary = summary;
  db.prepare('UPDATE entity_leadgen_tasks SET raw_data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(raw),
    now(),
    String(id),
  );
  return true;
}
