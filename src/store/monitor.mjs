// 监控任务的存储层。
//
// monitor_task_matches / monitor_task_cycles / monitor_task_video_comments
// 三张表已由原版 DDL 还原（见 src/store/schema.mjs），语义对齐
// monitorTaskDetailsStore.js：
//   - matches 按「用户」去重，不是按评论去重；matched=1 一旦置上不再回退
//   - cycles 每轮一行，记录 round / started_at / ended_at / status
//   - video_comments 留原始抓取记录，便于审计与回溯
//
// monitor_tasks 这张表**不是**原版还原的（原版任务详情存在文件/enc 里），
// 属于本工程的增量设计，用来放任务定义。
import crypto from 'node:crypto';

export const MONITOR_DDL = [
  `CREATE TABLE IF NOT EXISTS monitor_tasks (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     keyword TEXT NOT NULL,
     filter_keywords TEXT DEFAULT '',
     interval_ms INTEGER NOT NULL DEFAULT 1800000,
     max_rounds INTEGER NOT NULL DEFAULT 0,
     max_videos INTEGER NOT NULL DEFAULT 8,
     max_comments INTEGER NOT NULL DEFAULT 30,
     status TEXT NOT NULL DEFAULT 'idle',
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     last_run_at INTEGER,
     raw_data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_tasks_status ON monitor_tasks(status, updated_at DESC)`,
];

export function ensureMonitorSchema(db) {
  for (const sql of MONITOR_DDL) db.exec(sql);
}

export const hashKey = (...parts) =>
  crypto.createHash('sha1').update(parts.map((p) => (p ?? '').toString()).join('\u0001')).digest('hex');

// ───────────────────── 任务定义 ─────────────────────

export function createMonitorTask(db, task) {
  ensureMonitorSchema(db);
  const id = task.id || crypto.randomUUID();
  const ts = Date.now();
  db.prepare(
    `INSERT INTO monitor_tasks (id, name, keyword, filter_keywords, interval_ms, max_rounds,
       max_videos, max_comments, status, created_at, updated_at, raw_data)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    task.name || `监控:${task.keyword}`,
    task.keyword,
    (task.filterKeywords || []).join(','),
    task.intervalMs ?? 30 * 60_000,
    task.maxRounds ?? 0,
    task.maxVideos ?? 8,
    task.maxComments ?? 30,
    task.status || 'idle',
    ts,
    ts,
    JSON.stringify(task),
  );
  return id;
}

export function getMonitorTask(db, id) {
  ensureMonitorSchema(db);
  const row = db.prepare('SELECT * FROM monitor_tasks WHERE id = ?').get(id);
  return row ? { ...row } : null;
}

export function listMonitorTasks(db) {
  ensureMonitorSchema(db);
  const rows = db.prepare('SELECT * FROM monitor_tasks ORDER BY created_at DESC').all();
  return rows.map((r) => {
    const cycle = db
      .prepare('SELECT MAX(round) AS r FROM monitor_task_cycles WHERE task_id = ?')
      .get(r.id);
    const matched = db
      .prepare('SELECT COUNT(*) AS n FROM monitor_task_matches WHERE task_id = ? AND matched != 0')
      .get(r.id);
    return { ...r, round: cycle?.r ?? 0, matchedCount: matched?.n ?? 0 };
  });
}

export function setMonitorStatus(db, id, status, patch = {}) {
  ensureMonitorSchema(db);
  const ts = Date.now();
  db.prepare('UPDATE monitor_tasks SET status=?, updated_at=?, last_run_at=COALESCE(?, last_run_at) WHERE id=?').run(
    status,
    ts,
    patch.lastRunAt ?? null,
    id,
  );
}

// ───────────────────── 轮次 ─────────────────────

export function nextRound(db, taskId) {
  ensureMonitorSchema(db);
  const r = db.prepare('SELECT MAX(round) AS r FROM monitor_task_cycles WHERE task_id = ?').get(taskId);
  return (r?.r ?? 0) + 1;
}

export function openCycle(db, taskId, round) {
  ensureMonitorSchema(db);
  const id = hashKey(taskId, 'cycle', round);
  db.prepare(
    `INSERT INTO monitor_task_cycles (id, task_id, round, started_at, status, raw_data)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET started_at=excluded.started_at, status='running'`,
  ).run(id, taskId, round, Date.now(), 'running', JSON.stringify({ round }));
  return id;
}

export function closeCycle(db, cycleId, status, raw) {
  ensureMonitorSchema(db);
  db.prepare('UPDATE monitor_task_cycles SET ended_at=?, status=?, raw_data=? WHERE id=?').run(
    Date.now(),
    status,
    JSON.stringify(raw ?? {}),
    cycleId,
  );
}

export function listCycles(db, taskId, limit = 20) {
  ensureMonitorSchema(db);
  return db
    .prepare('SELECT * FROM monitor_task_cycles WHERE task_id = ? ORDER BY round DESC LIMIT ?')
    .all(taskId, limit)
    .map((r) => ({ ...r }));
}

// ───────────────────── 命中 ─────────────────────

/**
 * 写入/更新一条命中记录。按 userKey 去重；matched 一旦为真不再回退。
 * @returns {{created:boolean, matched:boolean}}
 */
export function upsertMatch(db, { taskId, userKey, nickname, matched, raw }) {
  ensureMonitorSchema(db);
  const id = hashKey(taskId, 'match', userKey);
  const exist = db.prepare('SELECT id, matched FROM monitor_task_matches WHERE id = ?').get(id);
  const now = Date.now();

  if (exist) {
    const keep = exist.matched || (matched ? 1 : 0);
    db.prepare('UPDATE monitor_task_matches SET ts=?, matched=?, nickname=?, raw_data=? WHERE id=?').run(
      now,
      keep,
      nickname ?? '',
      JSON.stringify(raw ?? {}),
      id,
    );
    return { created: false, matched: !!keep };
  }

  db.prepare(
    `INSERT INTO monitor_task_matches (id, task_id, ts, nickname, account_id, matched, raw_data)
     VALUES (?,?,?,?,'',?,?)`,
  ).run(id, taskId, now, nickname ?? '', matched ? 1 : 0, JSON.stringify(raw ?? {}));
  return { created: true, matched: !!matched };
}

export function listMatches(db, taskId, { onlyMatched = false, limit = 100 } = {}) {
  ensureMonitorSchema(db);
  const sql = onlyMatched
    ? 'SELECT * FROM monitor_task_matches WHERE task_id = ? AND matched != 0 ORDER BY ts DESC LIMIT ?'
    : 'SELECT * FROM monitor_task_matches WHERE task_id = ? ORDER BY ts DESC LIMIT ?';
  return db.prepare(sql).all(taskId, limit).map((r) => ({ ...r }));
}

export function matchStats(db, taskId) {
  ensureMonitorSchema(db);
  const total = db.prepare('SELECT COUNT(*) AS n FROM monitor_task_matches WHERE task_id = ?').get(taskId).n;
  const matched = db
    .prepare('SELECT COUNT(*) AS n FROM monitor_task_matches WHERE task_id = ? AND matched != 0')
    .get(taskId).n;
  return { total, matched };
}

// ───────────────────── 原始评论留痕 ─────────────────────

export function appendVideoComment(db, { taskId, videoId, status = 'success', raw }) {
  ensureMonitorSchema(db);
  const id = hashKey(taskId, 'vc', videoId, JSON.stringify(raw ?? {}).slice(0, 200));
  db.prepare(
    `INSERT INTO monitor_task_video_comments (id, task_id, ts, account_id, video_id, status, raw_data)
     VALUES (?,?,?,'',?,?,?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(id, taskId, Date.now(), videoId ?? '', status, JSON.stringify(raw ?? {}));
}

// ───────────────────── 通知去重 ─────────────────────

/**
 * 首次见到返回 true 并登记；已见过返回 false。
 * 用于「同一用户同一句话不要在后续轮次里重复告警」。
 */
export function firstSeen(db, key) {
  ensureMonitorSchema(db);
  const h = hashKey(key);
  const exist = db.prepare('SELECT 1 AS x FROM monitor_notified_keys WHERE key_hash = ?').get(h);
  if (exist) return false;
  db.prepare('INSERT INTO monitor_notified_keys (key_hash, created_at) VALUES (?, ?)').run(h, Date.now());
  return true;
}

/** 保存监控任务的自动动作配置（存在 raw_data.automation）。 */
export function setMonitorAutomation(db, id, automation) {
  const row = db.prepare('SELECT raw_data FROM monitor_tasks WHERE id = ?').get(String(id));
  if (!row) return false;
  let raw = {};
  try {
    raw = JSON.parse(row.raw_data || '{}');
  } catch {
    raw = {};
  }
  raw.automation = automation || null;
  db.prepare('UPDATE monitor_tasks SET raw_data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(raw),
    Date.now(),
    String(id),
  );
  return true;
}

/** 读取监控任务的自动动作配置。 */
export function getMonitorAutomation(db, id) {
  const row = db.prepare('SELECT raw_data FROM monitor_tasks WHERE id = ?').get(String(id));
  if (!row) return null;
  try {
    return JSON.parse(row.raw_data || '{}')?.automation || null;
  } catch {
    return null;
  }
}
