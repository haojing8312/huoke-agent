// 由 _tools/gen_schema.mjs 从原版 dbManager.js 抽取生成，请勿手改。
// 来源：recovered/dist-protected/main/dbManager.js（15 表 / 21 索引）
// 与原版保持一致，便于后续阶段对齐与迁移。

export const TABLES = [
  // sys_migrations
  `CREATE TABLE IF NOT EXISTS sys_migrations ( name TEXT PRIMARY KEY, executed_at INTEGER NOT NULL )`,
  // sys_kv
  `CREATE TABLE IF NOT EXISTS sys_kv ( key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL )`,
  // accounts
  `CREATE TABLE IF NOT EXISTS accounts ( id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT, nickname TEXT, avatar TEXT, cookie TEXT, fingerprintSeed TEXT, fingerprintPolicy TEXT, created_at INTEGER, updated_at INTEGER, raw_data TEXT NOT NULL )`,
  // processed_videos
  `CREATE TABLE IF NOT EXISTS processed_videos ( video_id TEXT PRIMARY KEY, title TEXT, author TEXT, lead_count INTEGER DEFAULT 0, updated_at INTEGER NOT NULL, raw_data TEXT NOT NULL )`,
  // leads
  `CREATE TABLE IF NOT EXISTS leads ( id TEXT PRIMARY KEY, lead_user_id TEXT, nickname TEXT, video_id TEXT, video_title TEXT, account_id TEXT, content TEXT, captured_at INTEGER NOT NULL, raw_data TEXT NOT NULL, is_high_intention INTEGER DEFAULT 0, lead_kind TEXT DEFAULT '', entry_source TEXT DEFAULT '', search_keyword TEXT DEFAULT '', account_name TEXT DEFAULT '', location TEXT DEFAULT '', sec_uid TEXT DEFAULT '', last_batch_follow_result TEXT DEFAULT '' )`,
  // monitor_notified_keys
  `CREATE TABLE IF NOT EXISTS monitor_notified_keys ( key_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL )`,
  // ai_agents
  `CREATE TABLE IF NOT EXISTS ai_agents ( id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, system_prompt TEXT, model TEXT, updated_at INTEGER NOT NULL, raw_data TEXT NOT NULL )`,
  // ai_agent_state
  `CREATE TABLE IF NOT EXISTS ai_agent_state ( id INTEGER PRIMARY KEY CHECK (id = 1), account_personas TEXT NOT NULL DEFAULT '{}', persona_test_configs TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL )`,
  // entity_leadgen_tasks
  `CREATE TABLE IF NOT EXISTS entity_leadgen_tasks ( id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER, end_reason TEXT DEFAULT '', remark TEXT DEFAULT '', updated_at INTEGER NOT NULL, raw_data TEXT NOT NULL )`,
  // entity_leadgen_leads
  `CREATE TABLE IF NOT EXISTS entity_leadgen_leads ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL, ts INTEGER NOT NULL, nickname TEXT DEFAULT '', source_type TEXT DEFAULT '', account_id TEXT DEFAULT '', raw_data TEXT NOT NULL, FOREIGN KEY (task_id) REFERENCES entity_leadgen_tasks(id) ON DELETE CASCADE )`,
  // monitor_task_matches
  `CREATE TABLE IF NOT EXISTS monitor_task_matches ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL, ts INTEGER NOT NULL, nickname TEXT DEFAULT '', account_id TEXT DEFAULT '', matched INTEGER NOT NULL DEFAULT 1, raw_data TEXT NOT NULL )`,
  // monitor_task_cycles
  `CREATE TABLE IF NOT EXISTS monitor_task_cycles ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1, started_at INTEGER, ended_at INTEGER, status TEXT DEFAULT 'done', raw_data TEXT NOT NULL )`,
  // monitor_task_video_comments
  `CREATE TABLE IF NOT EXISTS monitor_task_video_comments ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL, ts INTEGER NOT NULL, account_id TEXT DEFAULT '', video_id TEXT DEFAULT '', status TEXT DEFAULT 'success', raw_data TEXT NOT NULL )`,
  // leadgen_task_video_comments
  `CREATE TABLE IF NOT EXISTS leadgen_task_video_comments ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL, ts INTEGER NOT NULL, account_id TEXT, status TEXT NOT NULL, reason TEXT NOT NULL, raw_data TEXT NOT NULL )`,
  // self_warmup_events
  `CREATE TABLE IF NOT EXISTS self_warmup_events ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL, ts INTEGER NOT NULL, nickname TEXT DEFAULT '', account_id TEXT DEFAULT '', matched INTEGER NOT NULL DEFAULT 1, seen_key TEXT DEFAULT '', raw_data TEXT NOT NULL )`,
  // dm_templates（私信话术模板）
  `CREATE TABLE IF NOT EXISTS dm_templates ( id TEXT PRIMARY KEY, name TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL )`,
];

export const INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_leads_captured_at ON leads(captured_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_account_id ON leads(account_id)`,
  `CREATE INDEX IF NOT EXISTS idx_processed_videos_updated ON processed_videos(updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_entity_leadgen_tasks_created ON entity_leadgen_tasks(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_entity_leadgen_leads_task_ts ON entity_leadgen_leads(task_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_task_matches_task_ts ON monitor_task_matches(task_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_task_matches_task_matched ON monitor_task_matches(task_id, matched)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_task_cycles_task_started ON monitor_task_cycles(task_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_task_video_comments_task_ts ON monitor_task_video_comments(task_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_leadgen_vc_task_ts ON leadgen_task_video_comments(task_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_leadgen_vc_task_status ON leadgen_task_video_comments(task_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_self_warmup_events_task_ts ON self_warmup_events(task_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_self_warmup_events_task_seen ON self_warmup_events(task_id, seen_key)`,
  `CREATE INDEX IF NOT EXISTS idx_self_warmup_events_task_nick ON self_warmup_events(task_id, nickname)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_lead_user_id ON leads(lead_user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_nickname ON leads(nickname)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_lead_kind ON leads(lead_kind)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_intention ON leads(is_high_intention)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_account_name ON leads(account_name)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_entry_source ON leads(entry_source)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_sec_uid_unique ON leads(sec_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_dm_templates_updated ON dm_templates(updated_at DESC)`,
];

/** 垂直切片（搜索→采集→AI 判定→入库）实际用到的表。 */
export const CORE_TABLES = ['accounts', 'leads', 'processed_videos', 'leadgen_task_video_comments', 'sys_kv', 'sys_migrations'];

export const SCHEMA_VERSION = 2;
