// 意向判定的装配层：单条与批量都绑定**同一份**业务描述后交给执行器。
//
// 旧实现把 judge / judgeBatch 分散在 server.mjs，单条判定没带业务描述，
// 批量判定构造好了却没人传给管线，于是「人设」永远到不了模型。
// 装配集中到这里，调用方只拿 { judge, judgeBatch }，不再各自拼提示词。
import { PROMPTS, SCHEMAS } from '../prompts.mjs';

/**
 * @param {object} o
 * @param {string} [o.business] 我方业务描述（空 = 不限定行业）
 * @param {Function} o.execute   形如 ({prompt, schema, timeoutMs, attempts}) => {json}
 * @param {number} [o.batchTimeoutMs]
 */
export function createAiJudge({
  business = '',
  personaPrompt = '',
  execute,
  batchTimeoutMs = 180_000,
} = {}) {
  if (typeof execute !== 'function') throw new Error('createAiJudge 需要 execute');
  const bound = String(business || '').trim();
  const persona = String(personaPrompt || '').trim();

  const judge = async ({ comment, videoTitle = '', keyword = '' }) => {
    const r = await execute({
      prompt: PROMPTS.commentIntent({ comment, videoTitle, keyword, business: bound, personaPrompt: persona }),
      schema: SCHEMAS.commentIntent,
    });
    return r.json;
  };

  // 批量比逐条慢（5 条实测 61 秒），单独放宽超时；不在这里重试，
  // 失败由管线的对半拆批处理，比再等一个 180 秒更划算。
  const judgeBatch = async ({ items, keyword = '' }) => {
    const r = await execute({
      prompt: PROMPTS.commentIntentBatch({ items, keyword, business: bound, personaPrompt: persona }),
      schema: SCHEMAS.commentIntentBatch,
      timeoutMs: batchTimeoutMs,
      attempts: 1,
    });
    return r.json?.results || [];
  };

  return { judge, judgeBatch, business: bound, personaPrompt: persona };
}
