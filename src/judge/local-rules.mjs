// 评论意向的「本地判定层」——从原版 shared/localCommentAnalysis.js 逐字移植。
//
// 原版的设计意图：把明显的灌水/表情评论、以及命中了高意向短语的评论，
// 在本地就判掉，只有「本地判不了」的才提交云端 AI。能省大量调用，也更快。
//
// 一个重要差异：原版的规则表（genericNoiseExact / highIntentPhrases）是
// 服务端下发（getDynamicIntentRules / protectedRuntimeRegistry），源码里没有。
// 所以本文件里的默认词表是我按同类目常见表达整理的，**算法逐字一致，词表是我们自己的**。
// 词表可通过 env / 任务参数覆盖，也可以按行业改。

/** 去空白 + 去掉零宽字符（原版 normalizeCommentText）。 */
export function normalizeCommentText(text) {
  return String(text || '')
    .replace(/\s+/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

/** 去掉句末语气词/标点（原版 stripTailParticles）。 */
export function stripTailParticles(text) {
  return String(text || '').replace(/[吗嘛呢啊呀哦吧哈？?！!。.…~～]+$/g, '');
}

/**
 * 纯数字 / 灌水数字（原版 isPureNumericComment）。
 * 注意：原版对空串返回 true，但调用方会先拦长度 <2，所以不影响。
 */
export function isPureNumericComment(text) {
  if (!text) return true;
  const bare = text.replace(/[+＋\-－.．,，!！?？~～]/g, '');
  if (!bare) return false;
  if (/^\d+$/.test(bare)) return true;
  if (bare.length <= 6 && /^([0-9])\1+$/.test(bare)) return true;
  return false;
}

/** 仅表情或符号（原版 isEmojiOrSymbolOnly）。 */
export function isEmojiOrSymbolOnly(text) {
  const stripped = String(text || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[+\-_.·,，!！?？~～@#￥$%^&*()[\]{}|\\/<>《》「」『』“”‘’\s]/g, '');
  return stripped.length === 0 && String(text || '').trim().length > 0;
}

/**
 * 独立短语匹配（原版 matchesStandalonePhraseList）。
 * 规则：
 *   1. 去掉句末语气词后，精确等于短语 → 命中
 *   2. 原文 ≤12 字时：等于短语，或以短语开头且长度不超过「短语长度 + slack(默认3)」
 * 所以「多少钱」「多少钱一套」「怎么联系呀」都能命中，但「我朋友说怎么联系不上」不会。
 */
export function matchesStandalonePhraseList(text, phrases, slack = 3) {
  const src = String(text || '');
  const stripped = stripTailParticles(src);
  const list = Array.isArray(phrases) ? phrases.filter(Boolean) : [];
  if (!list.length) return false;
  if (list.includes(stripped) || list.includes(src)) return true;
  if (src.length <= 12) {
    for (const p of list) {
      if (src === p) return true;
      if (src.startsWith(p) && src.length <= p.length + slack) return true;
    }
  }
  return false;
}

/** 原版的本地决策对象。 */
function buildLocalDecision(decision, aiThought) {
  return { decision, replyContent: '', aiThought };
}

/** 常见无意义互动（原版 genericNoiseExact 的默认表）。 */
export const DEFAULT_NOISE_EXACT = Object.freeze([
  '哈哈',
  '哈哈哈',
  '哈哈哈哈',
  '呵呵',
  '嘿嘿',
  '嘻嘻',
  '666',
  '6666',
  '66666',
  '牛',
  '牛逼',
  '厉害',
  '赞',
  '好',
  '好的',
  '支持',
  '顶',
  '路过',
  '打卡',
  '学习了',
  '学到了',
  '收藏了',
  '已收藏',
  '谢谢分享',
  '感谢分享',
  '谢谢',
  '感谢',
  '分享',
  '回复',
  '作者赞过',
  '前排',
  '沙发',
  '关注了',
]);

/** 高意向短语（原版 highIntentPhrases 的默认表）。 */
export const DEFAULT_HIGH_INTENT_PHRASES = Object.freeze([
  '多少钱',
  '怎么卖',
  '怎么买',
  '哪里买',
  '在哪买',
  '怎么联系',
  '联系方式',
  '求联系方式',
  '怎么下单',
  '能下单吗',
  '价格',
  '报价',
  '多少钱一套',
  '有货吗',
  '还有货吗',
  '怎么收费',
  '收费标准',
  '微信多少',
  '加个微信',
  '加我微信',
  '私信我',
  '怎么合作',
  '想合作',
  '我要买',
  '我想买',
  '我想做',
  '我要做',
  '有需要',
  '我有需要',
  '求链接',
  '发个链接',
  '能发我',
  '怎么进群',
]);

/**
 * 判定一条评论能不能在本地判掉（原版 classifyCommentForAi）。
 *
 * @param {string} text 评论正文
 * @param {object} [opts]
 * @param {Set<string>|string[]} [opts.noiseSet]          噪声词表
 * @param {string[]} [opts.highIntentPhrases]             高意向短语表
 * @returns {{skipBackend:boolean, local:{decision:'ignore'|'like',replyContent:string,aiThought:string}|null}}
 */
export function classifyCommentForAi(text, opts = {}) {
  const noiseSet = opts.noiseSet instanceof Set ? opts.noiseSet : new Set(opts.noiseSet || DEFAULT_NOISE_EXACT);
  const phrases = Array.isArray(opts.highIntentPhrases) ? opts.highIntentPhrases : DEFAULT_HIGH_INTENT_PHRASES;

  const raw = String(text || '').trim();
  const normalized = normalizeCommentText(raw);

  if (!normalized || normalized.length < 2) {
    return { skipBackend: true, local: buildLocalDecision('ignore', '本地：内容过短或无有效文字') };
  }
  if (isPureNumericComment(normalized)) {
    return { skipBackend: true, local: buildLocalDecision('ignore', '本地：纯数字/灌水评论') };
  }
  if (noiseSet.has(normalized)) {
    return {
      skipBackend: true,
      local: buildLocalDecision('ignore', '本地：常见无意义互动「' + raw.slice(0, 16) + '」'),
    };
  }
  if (isEmojiOrSymbolOnly(raw)) {
    return { skipBackend: true, local: buildLocalDecision('ignore', '本地：仅表情或符号') };
  }
  if (matchesStandalonePhraseList(normalized, phrases)) {
    return {
      skipBackend: true,
      local: buildLocalDecision('like', '本地：高意向「' + raw.slice(0, 20) + '」'),
    };
  }
  return { skipBackend: false, local: null };
}

/**
 * 批量分流（原版 partitionLeadsForAiAnalysis）：
 * 返回要送给后端的、以及本地已经判掉的。
 */
export function partitionForAi(items, opts = {}) {
  const forBackend = [];
  const localDecisions = new Map();
  let localCount = 0;
  for (const item of items || []) {
    const r = classifyCommentForAi(item.content, opts);
    if (r.skipBackend && r.local) {
      localDecisions.set(item.key ?? item.id ?? localCount, r.local);
      localCount++;
    } else {
      forBackend.push(item);
    }
  }
  return { forBackend, localDecisions, localCount };
}

/**
 * 本地决策 → 统一的 verdict 形状（对应原版 applyLocalAiDecisionToLead：
 * isHighIntention = decision !== 'ignore'）。
 */
export function localDecisionToVerdict(local) {
  if (!local) return null;
  const isLead = local.decision !== 'ignore';
  return {
    isLead,
    intent: isLead ? 'high' : 'none',
    confidence: isLead ? 0.95 : 1,
    reason: local.aiThought || '',
    suggestedReply: local.replyContent || '',
    keywords: [],
    source: 'local',
  };
}
