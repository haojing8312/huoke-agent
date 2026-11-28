// 评论前置判定的测试：排除词 / 匹配模式 / 地区 / 作者 / 本地层。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideComment, normalizeRules, MATCH_MODES } from '../src/judge/classify.mjs';

const C = (text, extra = {}) => ({ text, author: '某人', ipLocation: '广东', ...extra });

test('排除评论关键词：命中即低意向，不调 AI', () => {
  const r = decideComment(C('加我微信领资料'), { excludedKeywords: ['领资料'] });
  assert.equal(r.action, 'local');
  assert.equal(r.verdict.intent, 'low');
  assert.equal(r.verdict.isLead, false);
  assert.match(r.verdict.reason, /命中排除评论关键词「领资料」/);
  assert.equal(r.verdict.source, 'excluded-keyword');
});

test('排除关键词不命中：继续往下走', () => {
  const r = decideComment(C('多少钱'), { excludedKeywords: ['领资料'] });
  assert.equal(r.action, 'local');
  assert.equal(r.verdict.intent, 'high'); // 本地高意向层命中
});

test('地区过滤：不在白名单直接跳过', () => {
  const r = decideComment(C('多少钱', { ipLocation: '新疆' }), { allowedRegions: ['广东', '浙江'] });
  assert.equal(r.action, 'skip');
  assert.equal(r.skipReason, 'region');
});

test('地区过滤：白名单为空时不限', () => {
  const r = decideComment(C('多少钱', { ipLocation: '新疆' }), { allowedRegions: [] });
  assert.equal(r.action, 'local');
});

test('排除作者本人', () => {
  const r = decideComment(C('多少钱', { author: '老王', videoAuthor: '老王' }), { excludeAuthor: true });
  assert.equal(r.action, 'skip');
  assert.equal(r.skipReason, 'author');
});

test('匹配模式 keyword：命中关键词即高意向，跳过 AI', () => {
  const r = decideComment(C('这个怎么联系'), { matchMode: 'keyword', intentionKeywords: ['怎么联系'] });
  assert.equal(r.action, 'local');
  assert.equal(r.verdict.intent, 'high');
  assert.equal(r.verdict.isLead, true);
  assert.match(r.verdict.reason, /匹配关键词「怎么联系」/);
});

test('匹配模式 keyword：未命中不算线索', () => {
  const r = decideComment(C('教程'), { matchMode: 'keyword', intentionKeywords: ['多少钱'] });
  assert.equal(r.action, 'local');
  assert.equal(r.verdict.intent, 'none');
  assert.equal(r.verdict.isLead, false);
});

test('匹配模式 keyword：关键词留空视为全部命中', () => {
  const r = decideComment(C('教程'), { matchMode: 'keyword', intentionKeywords: [] });
  assert.equal(r.verdict.isLead, true);
  assert.match(r.verdict.reason, /关键词留空/);
});

test('匹配模式 all：全部命中但仍要判定', () => {
  // 灌水评论仍会被本地层忽略
  const junk = decideComment(C('666'), { matchMode: 'all' });
  assert.equal(junk.action, 'local');
  assert.equal(junk.verdict.intent, 'none');
  // 本地判不了的交给 AI
  const real = decideComment(C('教程'), { matchMode: 'all' });
  assert.equal(real.action, 'judge');
});

test('匹配模式 ai（默认）：本地层 → 否则 AI', () => {
  assert.equal(decideComment(C('666')).action, 'local');
  assert.equal(decideComment(C('多少钱')).verdict.intent, 'high');
  assert.equal(decideComment(C('教程')).action, 'judge');
  assert.equal(decideComment(C('求教程')).action, 'judge');
});

test('normalizeRules：字符串/数组/缺省都能规整', () => {
  assert.deepEqual(normalizeRules({ excludedKeywords: 'a,b，c\n d' }).excludedKeywords, ['a', 'b', 'c', 'd']);
  assert.deepEqual(normalizeRules({ excludedKeywords: [' x ', ''] }).excludedKeywords, ['x']);
  assert.equal(normalizeRules({}).matchMode, 'ai');
  assert.equal(normalizeRules({ matchMode: '乱写' }).matchMode, 'ai');
  assert.equal(normalizeRules({ excludeAuthor: 'yes' }).excludeAuthor, false); // 只认 true
  assert.equal(normalizeRules({ excludeAuthor: true }).excludeAuthor, true);
});

test('MATCH_MODES 与原版三种模式一致', () => {
  assert.deepEqual([...MATCH_MODES], ['ai', 'keyword', 'all']);
});
