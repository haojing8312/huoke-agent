// 触达留痕表。
// 注意：这张表**不是**从原版还原的 —— 原版把触达结果塞在 leads.last_batch_follow_result。
// 这里单独建表，便于按线索/状态/时间去重与审计，属于本工程的增量设计。
import crypto from 'node:crypto';

export const OUTREACH_DDL = [
  `CREATE TABLE IF NOT EXISTS outreach_log (
     id TEXT PRIMARY KEY,
     lead_id TEXT,
     sec_uid TEXT,
     nickname TEXT,
     channel TEXT NOT NULL DEFAULT 'dm',
     text TEXT NOT NULL,
     status TEXT NOT NULL,
     code TEXT,
     reason TEXT,
     sent_at INTEGER NOT NULL,
     raw_data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_outreach_lead ON outreach_log(lead_id)`,
  `CREATE INDEX IF NOT EXISTS idx_outreach_status ON outreach_log(status, sent_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_outreach_secuid ON outreach_log(sec_uid)`,
];

export function ensureOutreachSchema(db) {
  for (const sql of OUTREACH_DDL) db.exec(sql);
}

/** 记录一次触达尝试。 */
export function logOutreach(db, entry) {
  ensureOutreachSchema(db);
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO outreach_log (id, lead_id, sec_uid, nickname, channel, text, status, code, reason, sent_at, raw_data)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    entry.leadId ?? null,
    entry.secUid ?? null,
    entry.nickname ?? null,
    entry.channel ?? 'dm',
    entry.text ?? '',
    entry.status,
    entry.code ?? null,
    entry.reason ?? null,
    entry.sentAt ?? Date.now(),
    JSON.stringify(entry.raw ?? {}),
  );
  return id;
}

/** 该线索是否已经成功触达过（避免重复打扰）。 */
export function alreadySent(db, { leadId, secUid }) {
  ensureOutreachSchema(db);
  if (leadId) {
    const r = db.prepare("SELECT 1 AS x FROM outreach_log WHERE lead_id = ? AND status = 'sent' LIMIT 1").get(leadId);
    if (r) return true;
  }
  if (secUid) {
    const r = db.prepare("SELECT 1 AS x FROM outreach_log WHERE sec_uid = ? AND status = 'sent' LIMIT 1").get(secUid);
    if (r) return true;
  }
  return false;
}

/**
 * 通用「已完成」判定，按动作渠道区分。
 * 关注成功记 followed，私信成功记 sent，两者互不干扰。
 */
export function alreadyDone(db, { leadId, secUid, channel = null, okStatuses = ['sent', 'followed'] }) {
  ensureOutreachSchema(db);
  const statuses = okStatuses.map(() => '?').join(',');
  const where = [`status IN (${statuses})`];
  const params = [...okStatuses];
  if (channel) {
    where.push('channel = ?');
    params.push(channel);
  }
  const hit = (col, val) => {
    if (!val) return false;
    const sql = `SELECT 1 AS x FROM outreach_log WHERE ${where.join(' AND ')} AND ${col} = ? LIMIT 1`;
    return !!db.prepare(sql).get(...params, val);
  };
  return hit('lead_id', leadId) || hit('sec_uid', secUid);
}

export function outreachStats(db) {
  ensureOutreachSchema(db);
  const byStatus = db
    .prepare('SELECT status, COUNT(*) AS n FROM outreach_log GROUP BY status ORDER BY n DESC')
    .all()
    .map((r) => ({ ...r }));
  const total = byStatus.reduce((a, b) => a + b.n, 0);
  const lastSentAt = db.prepare("SELECT MAX(sent_at) AS t FROM outreach_log WHERE status = 'sent'").get()?.t ?? null;
  return { total, byStatus, lastSentAt };
}

export function listOutreach(db, { limit = 50 } = {}) {
  ensureOutreachSchema(db);
  return db.prepare('SELECT * FROM outreach_log ORDER BY sent_at DESC LIMIT ?').all(limit);
}
