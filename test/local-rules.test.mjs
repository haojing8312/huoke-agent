// 本地判定层测试：算法逐字对齐原版 localCommentAnalysis.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCommentText,
  stripTailParticles,
  isPureNumericComment,
  isEmojiOrSymbolOnly,
  matchesStandalonePhraseList,
  classifyCommentForAi,
  partitionForAi,
  localDecisionToVerdict,
  DEFAULT_NOISE_EXACT,
  DEFAULT_HIGH_INTENT_PHRASES,
} from '../src/judge/local-rules.mjs';

test('normalizeCommentText: 去空白与零宽字符', () => {
  assert.equal(normalizeCommentText(' 多 少 钱 '), '多少钱');
  assert.equal(normalizeCommentText('多\u200B少\u200D钱\uFEFF'), '多少钱');
  assert.equal(normalizeCommentText(null), '');
});

test('stripTailParticles: 去句末语气词与标点', () => {
  assert.equal(stripTailParticles('多少钱？'), '多少钱');
  assert.equal(stripTailParticles('怎么联系呀~'), '怎么联系');
  assert.equal(stripTailParticles('有货吗'), '有货');
  // 中间的语气词不动
  assert.equal(stripTailParticles('怎么联系啊老板'), '怎么联系啊老板');
});

test('isPureNumericComment: 纯数字与重复数字算灌水', () => {
  assert.equal(isPureNumericComment('666'), true);
  assert.equal(isPureNumericComment('123456'), true);
  assert.equal(isPureNumericComment('111111'), true);
  assert.equal(isPureNumericComment('1,2,3'), true); // 标点被剔掉后仍是数字
  assert.equal(isPureNumericComment('1234567'), true);
  assert.equal(isPureNumericComment('a1'), false);
  assert.equal(isPureNumericComment('1个'), false);
});

test('isEmojiOrSymbolOnly: 纯表情/纯符号', () => {
  assert.equal(isEmojiOrSymbolOnly('👍👍'), true);
  assert.equal(isEmojiOrSymbolOnly('！！！'), true);
  assert.equal(isEmojiOrSymbolOnly('😂😂😂'), true);
  assert.equal(isEmojiOrSymbolOnly('好的'), false);
  assert.equal(isEmojiOrSymbolOnly('👍 好'), false);
  assert.equal(isEmojiOrSymbolOnly(''), false);
});

test('matchesStandalonePhraseList: 精确 / 前缀+3 / 不误伤长句', () => {
  const P = DEFAULT_HIGH_INTENT_PHRASES;
  assert.equal(matchesStandalonePhraseList('多少钱', P), true);
  assert.equal(matchesStandalonePhraseList('多少钱？', P), true); // 先去语气词
  assert.equal(matchesStandalonePhraseList('多少钱一套', P), true); // 前缀，长度 5 ≤ 3+3
  assert.equal(matchesStandalonePhraseList('怎么联系呀', P), true);
  // 长句不误判（原版要求 ≤12 字且不超过短语长度+3）
  assert.equal(matchesStandalonePhraseList('我朋友说这家怎么联系不上人', P), false);
  assert.equal(matchesStandalonePhraseList('教程', P), false);
  assert.equal(matchesStandalonePhraseList('求教程', P), false);
});

test('classifyCommentForAi: 五类分流与原版一致', () => {
  // 1) 过短
  assert.deepEqual(classifyCommentForAi('').local.decision, 'ignore');
  assert.match(classifyCommentForAi('').local.aiThought, /过短/);
  // 注意：'6' 先被长度拦住，不算纯数字
  assert.match(classifyCommentForAi('6').local.aiThought, /过短/);

  // 2) 纯数字
  assert.match(classifyCommentForAi('666').local.aiThought, /纯数字/);

  // 3) 噪声词
  assert.match(classifyCommentForAi('哈哈哈哈').local.aiThought, /无意义互动/);

  // 4) 纯表情
  assert.match(classifyCommentForAi('👍👍').local.aiThought, /表情|符号/);

  // 5) 高意向
  const like = classifyCommentForAi('多少钱');
  assert.equal(like.skipBackend, true);
  assert.equal(like.local.decision, 'like');
  assert.match(like.local.aiThought, /高意向/);

  // 6) 本地判不了 → 交云端
  for (const t of ['教程', '求教程', '求资料', '做成这个效果要多少钱', '有用外接数字人API么']) {
    const r = classifyCommentForAi(t);
    assert.equal(r.skipBackend, false, `「${t}」应交给云端`);
    assert.equal(r.local, null);
  }
});

test('classifyCommentForAi: 自定义词表可覆盖默认', () => {
  const r = classifyCommentForAi('安排一下', {
    noiseSet: new Set(['安排一下']),
    highIntentPhrases: [],
  });
  assert.equal(r.local.decision, 'ignore');
});

test('partitionForAi: 分流计数正确', () => {
  const items = [
    { key: 'a', content: '666' },
    { key: 'b', content: '多少钱' },
    { key: 'c', content: '教程' },
    { key: 'd', content: '👍' },
  ];
  const r = partitionForAi(items);
  assert.equal(r.localCount, 3);
  assert.equal(r.forBackend.length, 1);
  assert.equal(r.forBackend[0].key, 'c');
  assert.equal(r.localDecisions.get('b').decision, 'like');
  assert.equal(r.localDecisions.get('a').decision, 'ignore');
});

test('localDecisionToVerdict: 映射成统一 verdict', () => {
  const ignore = localDecisionToVerdict({ decision: 'ignore', replyContent: '', aiThought: '本地：纯数字' });
  assert.equal(ignore.isLead, false);
  assert.equal(ignore.intent, 'none');
  assert.equal(ignore.source, 'local');

  const like = localDecisionToVerdict({ decision: 'like', replyContent: '', aiThought: '本地：高意向' });
  assert.equal(like.isLead, true);
  assert.equal(like.intent, 'high');
  assert.equal(localDecisionToVerdict(null), null);
});

test('默认词表里不能混入「教程」这类学习党词', () => {
  assert.equal(DEFAULT_HIGH_INTENT_PHRASES.includes('教程'), false);
  assert.equal(DEFAULT_HIGH_INTENT_PHRASES.includes('求教程'), false);
  assert.equal(DEFAULT_NOISE_EXACT.includes('教程'), false);
});
