// 原版「复制链接」候选打分逻辑的移植测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptsCopyLinkCandidate,
  scoreCopyLinkCandidate,
  rankCopyLinkCandidates,
  COPY_LINK_MAX_TEXT_LEN,
} from '../src/collect/copy-link-score.mjs';

const LABELS = ['复制链接'];

const mk = (o) => ({ w: 120, h: 32, left: 200, top: 600, exact: true, norm: '复制链接', ...o });

test('过滤：文案必须包含 label', () => {
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制链接' }), LABELS), true);
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制链接，打开抖音' }), LABELS), true);
  // 「复制分享链接」不含「复制链接」子串（中间隔了「分享」），要单独列为 label 才认
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制分享链接' }), LABELS), false);
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制分享链接' }), ['复制链接', '复制分享链接']), true);
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '分享给朋友' }), LABELS), false);
});

test('过滤：文案长度 > 24 丢弃', () => {
  const long = '复制链接' + 'x'.repeat(COPY_LINK_MAX_TEXT_LEN);
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: long }), LABELS), false);
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制链接'.padEnd(24, 'y') }), LABELS), true);
});

test('过滤：矩形必须 ≥ 24×16', () => {
  assert.equal(acceptsCopyLinkCandidate(mk({ w: 23 }), LABELS), false);
  assert.equal(acceptsCopyLinkCandidate(mk({ h: 15 }), LABELS), false);
  assert.equal(acceptsCopyLinkCandidate(mk({ w: 24, h: 16 }), LABELS), true);
});

test('过滤：命中 reject 正则丢弃', () => {
  const re = /已复制|复制失败/;
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制链接已复制' }), LABELS, re), false);
  assert.equal(acceptsCopyLinkCandidate(mk({ norm: '复制链接' }), LABELS, re), true);
});

test('打分：位置权重 120 / 40 / 0', () => {
  const vh = 800;
  // top > vh*0.42 = 336 → 120
  assert.equal(scoreCopyLinkCandidate(mk({ top: 600, w: 180, exact: false, left: 2000 }), { viewportW: 1000, viewportH: vh }), 120 + 0 + 30 + 0 + 27);
  // vh*0.28 = 224 < top ≤ 336 → 40
  assert.equal(scoreCopyLinkCandidate(mk({ top: 300, w: 180, exact: false, left: 2000 }), { viewportW: 1000, viewportH: vh }), 40 + 0 + 30 + 0 + 27);
  // top ≤ 224 → 0
  assert.equal(scoreCopyLinkCandidate(mk({ top: 100, w: 180, exact: false, left: 2000 }), { viewportW: 1000, viewportH: vh }), 0 + 0 + 30 + 0 + 27);
});

test('打分：完全相等 +80、宽度 88~280 +30、靠左 +20', () => {
  const base = { viewportW: 1000, viewportH: 800 };
  assert.equal(scoreCopyLinkCandidate(mk({ exact: true, w: 120, left: 100, top: 700 }), base), 120 + 80 + 30 + 20 + 18);
  assert.equal(scoreCopyLinkCandidate(mk({ exact: false, w: 120, left: 100, top: 700 }), base), 120 + 0 + 30 + 20 + 18);
  // 宽度不在 88~280 → 无 +30
  assert.equal(scoreCopyLinkCandidate(mk({ exact: false, w: 60, left: 100, top: 700 }), base), 120 + 0 + 0 + 20 + 9);
  // 靠右 → 无 +20
  assert.equal(scoreCopyLinkCandidate(mk({ exact: false, w: 120, left: 900, top: 700 }), base), 120 + 0 + 30 + 0 + 18);
});

test('打分：宽度权重封顶 180', () => {
  const s = scoreCopyLinkCandidate(mk({ exact: false, w: 400, left: 2000, top: 100 }), { viewportW: 1000, viewportH: 800 });
  assert.equal(s, 0 + 0 + 0 + 0 + 27); // 400 > 280 无 +30，但 min(400,180)*0.15 = 27
});

test('排序：更靠下、完全相等、宽度合适的胜出', () => {
  const cands = [
    mk({ norm: '复制链接', top: 100, exact: false, w: 60 }), // 低分
    mk({ norm: '复制链接', top: 700, exact: true, w: 120 }), // 高分
    mk({ norm: '复制分享链接', top: 700, exact: false, w: 120 }), // 中高分
  ];
  const ranked = rankCopyLinkCandidates(cands, {
    viewportW: 1000,
    viewportH: 800,
    labels: ['复制链接', '复制分享链接'],
  });
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].exact, true, '完全相等的那条应排第一');
  assert.equal(ranked[2].top, 100, '最靠上的应排最后');
  // 降序确认
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score);
});

test('排序：不满足过滤条件的候选被丢掉', () => {
  const cands = [
    mk({ norm: '分享给朋友' }),
    mk({ norm: '复制链接已复制', }), // 长度 7，允许；但会被 reject 过滤
    mk({ norm: '复制链接' }),
  ];
  const ranked = rankCopyLinkCandidates(cands, { viewportW: 1000, viewportH: 800, labels: LABELS, rejectRe: /已复制/ });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].norm, '复制链接');
});

test('排序：空输入安全', () => {
  assert.deepEqual(rankCopyLinkCandidates([], {}), []);
  assert.deepEqual(rankCopyLinkCandidates(null, {}), []);
});
