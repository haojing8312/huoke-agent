// 评论前置判定：对应原版的「排除评论关键词 / 意向匹配模式 / 地区过滤 / 排除作者」，
// 以及本地判定层。全部是纯函数，便于单测。
//
// 判定顺序（对齐原版语义）：
//   1. 地区过滤 / 排除作者 → 直接跳过，不记录
//   2. 命中「排除评论关键词」→ 判低意向，不调 AI，不执行动作
//   3. 意向匹配模式：
//        keyword → 只按意向关键词判断，命中即高意向，跳过 AI
//        all     → 全部视为命中，继续走本地层 / AI
//        ai      → 直接走本地层 / AI
//   4. 本地判定层（灌水/表情 → 忽略；高意向短语 → 直接高意向）
//   5. 剩下的交给云端 AI
import { classifyCommentForAi, localDecisionToVerdict } from './local-rules.mjs';

export const MATCH_MODES = Object.freeze(['ai', 'keyword', 'all']);

const hitAny = (text, words) => {
  const t = String(text || '');
  return (words || []).filter(Boolean).find((w) => t.includes(w)) || null;
};

/**
 * @param {{text:string, author?:string, ipLocation?:string, videoAuthor?:string}} comment
 * @param {object} [rules]
 * @param {'ai'|'keyword'|'all'} [rules.matchMode='ai']
 * @param {string[]} [rules.intentionKeywords]    keyword 模式用；空 = 全部命中
 * @param {string[]} [rules.excludedKeywords]     命中即低意向
 * @param {boolean}  [rules.excludeAuthor=false]  排除视频作者本人
 * @param {string[]} [rules.allowedRegions]       地区白名单，空 = 不限
 * @param {Set<string>|string[]} [rules.noiseSet]
 * @param {string[]} [rules.highIntentPhrases]
 * @returns {{action:'skip'|'local'|'judge', verdict?:object, skipReason?:string, matchMode:string}}
 */
export function decideComment(comment, rules = {}) {
  const text = String(comment?.text || '');
  const mode = MATCH_MODES.includes(rules.matchMode) ? rules.matchMode : 'ai';

  // 1) 地区过滤
  const regions = (rules.allowedRegions || []).filter(Boolean);
  if (regions.length) {
    const loc = String(comment?.ipLocation || '');
    if (!regions.some((r) => loc.includes(r))) {
      return { action: 'skip', skipReason: 'region', matchMode: mode };
    }
  }

  // 2) 排除作者本人
  if (rules.excludeAuthor && comment?.author && comment?.videoAuthor) {
    if (String(comment.author).trim() === String(comment.videoAuthor).trim()) {
      return { action: 'skip', skipReason: 'author', matchMode: mode };
    }
  }

  // 3) 排除评论关键词 → 判低意向，不调 AI
  const excluded = hitAny(text, rules.excludedKeywords);
  if (excluded) {
    return {
      action: 'local',
      matchMode: mode,
      verdict: {
        isLead: false,
        intent: 'low',
        confidence: 0.99,
        reason: `命中排除评论关键词「${excluded}」，直接判定为低意向`,
        suggestedReply: '',
        keywords: [excluded],
        source: 'excluded-keyword',
      },
    };
  }

  // 4) 意向匹配模式
  if (mode === 'keyword') {
    const kw = (rules.intentionKeywords || []).filter(Boolean);
    const hit = kw.length === 0 ? null : hitAny(text, kw);
    const matched = kw.length === 0 ? true : !!hit;
    if (!matched) {
      return {
        action: 'local',
        matchMode: mode,
        verdict: {
          isLead: false,
          intent: 'none',
          confidence: 1,
          reason: '未匹配到设置的关键词',
          suggestedReply: '',
          keywords: [],
          source: 'keyword-mode',
        },
      };
    }
    return {
      action: 'local',
      matchMode: mode,
      verdict: {
        isLead: true,
        intent: 'high',
        confidence: 0.9,
        reason: kw.length === 0 ? '关键词留空，视为全部命中' : `匹配关键词「${hit}」`,
        suggestedReply: '',
        keywords: hit ? [hit] : [],
        source: 'keyword-mode',
      },
    };
  }

  // 5) 本地判定层
  const local = classifyCommentForAi(text, {
    noiseSet: rules.noiseSet,
    highIntentPhrases: rules.highIntentPhrases,
  });
  if (local.skipBackend && local.local) {
    return { action: 'local', matchMode: mode, verdict: localDecisionToVerdict(local.local) };
  }

  // 6) 交给云端 AI
  return { action: 'judge', matchMode: mode };
}

/** 把规则的默认值补齐，便于从 env / 任务参数构造。 */
export function normalizeRules(input = {}) {
  const arr = (v) =>
    Array.isArray(v)
      ? v.map((x) => String(x).trim()).filter(Boolean)
      : typeof v === 'string'
        ? v
            .split(/[,，\n]/)
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
  return {
    matchMode: MATCH_MODES.includes(input.matchMode) ? input.matchMode : 'ai',
    intentionKeywords: arr(input.intentionKeywords),
    excludedKeywords: arr(input.excludedKeywords),
    excludeAuthor: input.excludeAuthor === true,
    allowedRegions: arr(input.allowedRegions),
    noiseSet: input.noiseSet,
    highIntentPhrases: Array.isArray(input.highIntentPhrases) ? input.highIntentPhrases : undefined,
  };
}
