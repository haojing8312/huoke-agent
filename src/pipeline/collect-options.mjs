// 采集入口的配置解析：把一次 HTTP 提交（或一份历史快照）收敛成**唯一一份**有效配置，
// 并生成可原样重放的带版本快照。
//
// 为什么需要这一层：
//   旧入口把「请求体 / 环境变量 / 界面默认值 / 任务参数」各解释一遍，结果
//   实际选了宿主采集却把来源记成 fixture；地区条件只存在内存规则里，落库时丢掉；
//   人设只存 id，不展开成业务描述，模型永远收到「未配置业务描述」。
//   解析只在这里做一次，管线、快照和重跑都用同一份结果。
//
// 约束：
//   - 新任务：显式值 > 人设展开 > 环境变量 > 默认值（业务描述显式优先是本提案的产品选择）
//   - 重跑：快照是权威来源，**不读环境变量**，避免改 env 悄悄改变历史任务的口径
//   - 旧记录没有快照版本：能确定的值原样保留，并在完整性里标出缺项
import { normalizeTaskConfig } from './defaults.mjs';
import { normalizeRules } from '../judge/classify.mjs';
import { BUILTIN_PERSONAS, listPersonas, personaToBusiness } from '../tasks/personas.mjs';

/** 快照格式版本；格式变化时递增，旧快照按 legacy 读取。 */
export const COLLECT_OPTIONS_VERSION = 1;

/** 产品只有真站采集；fixture 仅供 CLI / 离线测试显式指定。 */
export const COLLECT_SOURCES = Object.freeze(['electron', 'fixture']);

export class CollectOptionsError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'CollectOptionsError';
    this.code = code;
  }
}

const clampInt = (v, dflt, min, max) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
};

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());

/** 环境变量里的逗号/换行列表（HUOKE_ 前缀；与 config.mjs 保持同一前缀）。 */
function envList(env, name) {
  return String(env[name] || '')
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function lookupPersona({ db, personas }, id) {
  if (!id) return null;
  if (Array.isArray(personas)) return personas.find((p) => p.id === id) || null;
  if (db) {
    try {
      const hit = listPersonas(db).find((p) => p.id === id);
      if (hit) return hit;
    } catch {
      /* 表还没建好时回落到内置人设 */
    }
  }
  // 内置人设未必已经写库（首次访问 /api/personas 才 seed），这里直接回落到常量
  return BUILTIN_PERSONAS.find((p) => p.id === id) || null;
}

/**
 * 历史参数完整性。旧记录（没有 version）无法还原来源/人设/业务描述，
 * 只能如实标出，不能猜。
 */
export function describeParamsCompleteness(params) {
  if (!params || typeof params !== 'object') {
    return { complete: false, legacy: false, warnings: ['这个任务没有保存参数，无法重跑'] };
  }
  if (Number(params.version) >= COLLECT_OPTIONS_VERSION) {
    return { complete: true, legacy: false, warnings: [] };
  }

  const warnings = ['历史记录没有带版本的配置快照，缺失字段按默认值处理'];
  if (!params.source) warnings.push('历史来源缺失，重跑将按当前产品默认来源（electron）');
  else if (params.source === 'fixture') warnings.push('历史来源记为 fixture，旧入口可能误记，重跑仍沿用该值');
  else if (!COLLECT_SOURCES.includes(String(params.source))) {
    warnings.push(`历史来源「${params.source}」无法识别，重跑按产品默认来源（electron）`);
  }
  if (!params.taskConfig?.business && !params.business) {
    const hasPersonaId = !!(params.personaId || params.taskConfig?.personaId);
    warnings.push(
      hasPersonaId
        ? '历史只保存了人设 id，业务描述将按当前人设展开，可能与当时不同'
        : '历史业务描述缺失，无法从现有数据还原',
    );
  }
  if (!params.intentRules) warnings.push('历史过滤条件（地区 / 排除词 / 排除作者）未保存');
  return { complete: false, legacy: true, warnings };
}

/**
 * 解析本次采集的有效配置。
 *
 * @param {object} input  HTTP 请求体，或 /api/tasks/rerun 取回的历史参数
 * @param {object} [ctx]
 * @param {import('node:sqlite').DatabaseSync} [ctx.db] 用于展开人设
 * @param {object[]} [ctx.personas] 直接给人设列表（单测用）
 * @param {object} [ctx.env] 默认 process.env
 * @returns {{options:object, snapshot:object, completeness:object}}
 */
export function resolveCollectOptions(input = {}, { db, personas, env = process.env } = {}) {
  const snap = input && typeof input === 'object' ? input : {};
  const isVersionedSnapshot = Number(snap.version) >= COLLECT_OPTIONS_VERSION;
  const isLegacyRerun = !isVersionedSnapshot && !!snap.rerunOfTaskId;
  const origin = isVersionedSnapshot || isLegacyRerun ? 'rerun' : 'new';
  // 重跑不读环境变量：快照是原任务的唯一口径
  const useEnv = origin === 'new';

  const keyword = str(snap.keyword);
  if (!keyword) throw new CollectOptionsError('keyword 必填', 'KEYWORD_REQUIRED');

  const sourceInput = str(snap.source);
  let source = sourceInput || 'electron';
  if (!COLLECT_SOURCES.includes(source)) {
    // 旧记录里出现过无法识别的来源：重跑按产品默认来源，并保留完整性告警；新提交直接拒绝
    if (origin === 'rerun') source = 'electron';
    else
      throw new CollectOptionsError(
        `不支持的数据源：${source}（可选 ${COLLECT_SOURCES.join(' / ')}）`,
        'BAD_SOURCE',
      );
  }

  const rawCfg = snap.taskConfig && typeof snap.taskConfig === 'object' ? snap.taskConfig : {};
  const cfg = normalizeTaskConfig(rawCfg);
  const personaId = str(snap.personaId) || str(rawCfg.personaId) || '';

  // 业务描述与人设附加提示：
  //   - 带版本快照：**权威**，business 即使是空串也原样保留，不因当前人设变化而重算
  //   - 新任务：显式 > 人设展开 > 环境变量；人设附加提示始终单独带上
  //   - 旧记录：能确定的原样沿用，无法确定的留告警
  const savedBusiness = str(rawCfg.business) || str(snap.business);
  let business = '';
  let businessSource = 'none';
  let personaPrompt = '';

  if (isVersionedSnapshot) {
    business = savedBusiness;
    personaPrompt = str(snap.personaPrompt ?? rawCfg.personaPrompt);
    businessSource = business ? 'snapshot' : 'snapshot-empty';
  } else {
    const persona = personaId ? lookupPersona({ db, personas }, personaId) : null;
    personaPrompt = str(persona?.prompt);
    if (savedBusiness) {
      business = savedBusiness;
      businessSource = origin === 'rerun' ? 'snapshot' : 'explicit';
    } else if (persona) {
      const expanded = personaToBusiness(persona);
      if (expanded) {
        business = expanded;
        businessSource = origin === 'rerun' ? 'snapshot-persona' : 'persona';
      }
    }
    if (!business && useEnv) {
      const envBusiness = str(env.HUOKE_BUSINESS);
      if (envBusiness) {
        business = envBusiness;
        businessSource = 'env';
      }
    }
  }

  // 规则：请求体 → 历史快照 → 环境变量（仅新任务）→ 默认值
  const savedRules = snap.intentRules && typeof snap.intentRules === 'object' ? snap.intentRules : {};
  const envOr = (name, dflt) => (useEnv ? env[name] : undefined) ?? dflt;

  const matchModeInput =
    snap.matchMode ?? savedRules.matchMode ?? envOr('HUOKE_MATCH_MODE', cfg.commentIntentMatchMode);
  // 旧入口：省略意向词 = 不额外限制（env 有值才用），不会回落到任务配置里的默认词。
  // 显式传空串/空数组仍表示「已清空」，沿用这个语义。
  const intentionInput =
    snap.intentionKeywords ??
    savedRules.intentionKeywords ??
    (useEnv ? envList(env, 'HUOKE_INTENTION_KEYWORDS') : undefined);
  const excludedInput =
    snap.excludedKeywords ?? savedRules.excludedKeywords ?? envOr('HUOKE_EXCLUDED_KEYWORDS', []);
  const excludeAuthorInput =
    snap.excludeAuthor ??
    savedRules.excludeAuthor ??
    (useEnv ? env.HUOKE_EXCLUDE_AUTHOR === '1' : false);
  const regionsInput =
    snap.allowedRegions ?? savedRules.allowedRegions ?? envOr('HUOKE_ALLOWED_REGIONS', []);

  const rules = normalizeRules({
    matchMode: matchModeInput,
    intentionKeywords: intentionInput,
    excludedKeywords: excludedInput,
    excludeAuthor: excludeAuthorInput === true,
    allowedRegions: regionsInput,
  });

  const maxVideos = clampInt(snap.maxVideos, 0, 0, 5000); // 0 = 用配置区间
  // 旧入口语义：空值 / 0 / 非数字都回落到 50，不能变成「不限」。
  const maxComments = Math.min(20000, Math.max(1, Number(snap.maxComments) || 50));
  const maxAgeDays = clampInt(
    snap.maxAgeDays ?? (useEnv ? env.HUOKE_MAX_AGE_DAYS : 0),
    0,
    0,
    3650,
  );

  // 自定义离线夹具：内容随快照一起保存，重跑不依赖原文件是否还在
  const fixture =
    snap.fixture && typeof snap.fixture === 'object' && !Array.isArray(snap.fixture)
      ? snap.fixture
      : null;

  // 快照里也回写解析后的值与来源，避免下次重跑再猜
  const taskConfig = {
    ...cfg,
    business,
    commentIntentMatchMode: rules.matchMode,
    intentionKeywords: rules.intentionKeywords.join('，'),
    ...(personaPrompt ? { personaPrompt } : {}),
    ...(personaId ? { personaId } : {}),
  };

  const rerunOfTaskId = str(snap.rerunOfTaskId) || null;
  const taskName = str(snap.taskName) || `采集:${keyword}`;

  const options = {
    keyword,
    source,
    maxVideos,
    maxComments,
    maxAgeDays,
    taskConfig,
    intentRules: rules,
    personaId: personaId || null,
    personaPrompt,
    business,
    businessSource,
    taskName,
    rerunOfTaskId,
    origin,
  };

  const snapshot = {
    version: COLLECT_OPTIONS_VERSION,
    createdAt: Number(snap.createdAt) || Date.now(),
    keyword,
    source,
    maxVideos,
    maxComments,
    maxAgeDays,
    taskConfig,
    intentRules: {
      matchMode: rules.matchMode,
      intentionKeywords: rules.intentionKeywords,
      excludedKeywords: rules.excludedKeywords,
      excludeAuthor: rules.excludeAuthor,
      allowedRegions: rules.allowedRegions,
    },
    personaId: personaId || null,
    personaPrompt,
    business,
    businessSource,
    taskName,
    rerunOfTaskId,
    ...(fixture ? { fixture } : {}),
  };

  options.fixture = fixture;

  return {
    options,
    snapshot,
    // 新任务生成了完整快照；只有重跑才需要评估历史记录的完整性
    completeness:
      origin === 'new'
        ? { complete: true, legacy: false, warnings: [] }
        : describeParamsCompleteness(snap),
  };
}

/** 把一次运行的快照复制成下一次重跑可用的参数（保留原快照，只补重跑来源）。 */
export function snapshotForRerun(params, rerunOfTaskId) {
  return { ...(params || {}), rerunOfTaskId };
}
