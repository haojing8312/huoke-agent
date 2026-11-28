#!/usr/bin/env node
// 查看库里的线索与触达记录。
//   node bin/leads.mjs [limit]
import { openDb } from '../src/store/db.mjs';
import { config } from '../src/config.mjs';
import { outreachStats } from '../src/store/outreach.mjs';

const limit = Number(process.argv[2]) || 30;
const db = openDb(config.dbPath);

const rows = db
  .prepare('SELECT id, nickname, sec_uid, content, search_keyword, is_high_intention, captured_at FROM leads ORDER BY captured_at DESC LIMIT ?')
  .all(limit);

console.log(`数据库: ${config.dbPath}`);
console.log(`线索（最近 ${rows.length} 条）:`);
for (const r of rows) {
  const hi = r.is_high_intention ? '高' : '　';
  const sec = r.sec_uid ? `sec=${r.sec_uid.slice(0, 24)}` : 'sec=-';
  console.log(`  [${hi}] ${r.nickname}  ${sec}  ${String(r.content || '').slice(0, 34)}`);
}

const withSec = db.prepare("SELECT COUNT(*) AS n FROM leads WHERE sec_uid IS NOT NULL AND sec_uid != ''").get().n;
console.log(`\n可触达（有 sec_uid）: ${withSec} / ${db.prepare('SELECT COUNT(*) AS n FROM leads').get().n}`);

const st = outreachStats(db);
console.log(`\n触达统计: 总计 ${st.total}  最后发送 ${st.lastSentAt ? new Date(st.lastSentAt).toISOString() : '无'}`);
for (const s of st.byStatus) console.log(`  ${s.status}: ${s.n}`);
