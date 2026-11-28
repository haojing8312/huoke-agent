// SQLite 存储层：使用 Node 内置 node:sqlite，无需编译原生模块。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TABLES, INDEXES, SCHEMA_VERSION } from './schema.mjs';

/**
 * 打开（必要时创建）数据库并应用 schema。
 * @param {string} file 路径或 ':memory:'
 */
export function openDb(file = ':memory:') {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  const db = new DatabaseSync(file);

  // 内存库不支持 WAL，忽略即可
  if (file !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL');
    } catch {
      /* 某些文件系统不支持 WAL，退回默认日志模式 */
    }
  }
  db.exec('PRAGMA foreign_keys = ON');

  applySchema(db);
  return db;
}

/** 幂等建表 + 记录迁移版本。 */
export function applySchema(db) {
  for (const sql of TABLES) db.exec(sql);
  for (const sql of INDEXES) db.exec(sql);

  const name = `schema_v${SCHEMA_VERSION}`;
  const hit = db.prepare('SELECT name FROM sys_migrations WHERE name = ?').get(name);
  if (!hit) {
    db.prepare('INSERT INTO sys_migrations (name, executed_at) VALUES (?, ?)').run(name, Date.now());
  }
}

export function schemaVersion(db) {
  const rows = db.prepare('SELECT name FROM sys_migrations ORDER BY name').all();
  return rows.map((r) => r.name);
}

/** 列出实际存在的表，便于测试断言。 */
export function tableNames(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}
