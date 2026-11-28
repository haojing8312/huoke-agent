// 养号事件存储。
//
// 表 self_warmup_events 是原版还原的（dbManager.js），语义：
//   task_id + seen_key 去重、matched 标记是否命中、raw_data 存原始细节。
// 本工程把它用作「浏览/点赞」的动作流水，seen_key 用 videoId，
// 保证同一视频在同一个任务里不会被重复记录。
import crypto from 'node:crypto';

export const warmupHash = (...parts) =>
  crypto.createHash('sha1').update(parts.map((p) => (p ?? '').toString()).join('\u0001')).digest('hex');

/**
 * 记录一次养号动作。
 * @param {object} o
 * @param {string} o.taskId   养号批次 id
 * @param {string} o.videoId
 * @param {'view'|'liked'|'would-like'|'already-liked'|'like-failed'} o.action
 * @param {string} [o.author]
 * @param {boolean} [o.matched] 是否真的产生了互动（点赞）
 */
export function recordWarmupEvent(db, { taskId, videoId, action, author = '', matched = false, raw = {} }) {
  const seenKey = `${videoId}:${action}`;
  const id = warmupHash(taskId, seenKey);
  db.prepare(
    `INSERT INTO self_warmup_events (id, task_id, ts, nickname, account_id, matched, seen_key, raw_data)
     VALUES (?,?,?,?,'',?,?,?)
     ON CONFLICT(id) DO UPDATE SET ts=excluded.ts, matched=excluded.matched, raw_data=excluded.raw_data`,
  ).run(id, taskId, Date.now(), author || '', matched ? 1 : 0, seenKey, JSON.stringify({ action, videoId, ...raw }));
  return id;
}

export function listWarmupEvents(db, { taskId, limit = 50 } = {}) {
  const sql = taskId
    ? 'SELECT * FROM self_warmup_events WHERE task_id = ? ORDER BY ts DESC LIMIT ?'
    : 'SELECT * FROM self_warmup_events ORDER BY ts DESC LIMIT ?';
  const rows = taskId ? db.prepare(sql).all(taskId, limit) : db.prepare(sql).all(limit);
  return rows.map((r) => ({ ...r }));
}

export function warmupStats(db, { taskId } = {}) {
  const where = taskId ? 'WHERE task_id = ?' : '';
  const params = taskId ? [taskId] : [];
  const cond = where ? ' AND' : ' WHERE';

  const total = db.prepare(`SELECT COUNT(*) AS n FROM self_warmup_events ${where}`).get(...params).n;

  // 按动作分别统计：matched!=0 只表示动作成功，必须再看 seen_key 的动作后缀。
  // 否则 collected/shared 会被算进 liked。
  const countAction = (action) =>
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM self_warmup_events ${where}${cond} matched != 0 AND seen_key LIKE ?`,
      )
      .get(...params, `%:${action}`).n;

  const liked = countAction('liked');
  const collected = countAction('collected');
  const shared = countAction('shared');
  const last = db.prepare(`SELECT MAX(ts) AS t FROM self_warmup_events ${where}`).get(...params)?.t ?? null;

  return { total, matched: liked + collected + shared, liked, collected, shared, lastAt: last };
}

/** 同一视频是否已经在某个任务里点过赞（跨批次避免重复点赞）。 */
export function alreadyLiked(db, videoId) {
  return alreadyActed(db, videoId, 'liked');
}

/** 通用：同一视频的某个互动动作是否已经成功做过。 */
export function alreadyActed(db, videoId, action) {
  const row = db
    .prepare('SELECT 1 AS x FROM self_warmup_events WHERE seen_key = ? AND matched != 0 LIMIT 1')
    .get(`${videoId}:${action}`);
  return !!row;
}
