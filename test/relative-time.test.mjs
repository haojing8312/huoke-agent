// 相对时间解析 + 时间范围过滤的测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRelativeTime, withinMaxAge } from '../src/collect/relative-time.mjs';

test('parseRelativeTime: 各单位换算', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  assert.equal(parseRelativeTime('刚刚').days, 0);
  assert.ok(near(parseRelativeTime('30秒前').days, 30 / 86400));
  assert.ok(near(parseRelativeTime('5分钟前').days, 5 / 1440));
  assert.ok(near(parseRelativeTime('3小时前').days, 3 / 24));
  assert.ok(near(parseRelativeTime('2个小时前').days, 2 / 24));
  assert.equal(parseRelativeTime('3天前').days, 3);
  assert.equal(parseRelativeTime('1周前').days, 7);
  assert.equal(parseRelativeTime('6月前').days, 180);
  assert.equal(parseRelativeTime('1年前').days, 365);
});

test('parseRelativeTime: 绝对日期', () => {
  const now = Date.UTC(2026, 5, 1);
  const r = parseRelativeTime('2026-05-23', now);
  assert.ok(Math.abs(r.days - 9) < 1.01, `应约 9 天，实际 ${r.days}`);
});

test('parseRelativeTime: 解析不了返回 null', () => {
  for (const t of ['', '合集', '02:33', '3737', 'abc', null]) {
    assert.equal(parseRelativeTime(t), null, `「${t}」不应被解析`);
  }
});

test('withinMaxAge: 范围内保留、超范围丢弃', () => {
  assert.equal(withinMaxAge(3, 30), true);
  assert.equal(withinMaxAge(180, 30), false);
  assert.equal(withinMaxAge(365, 30), false);
});

test('withinMaxAge: maxAgeDays<=0 表示不限', () => {
  assert.equal(withinMaxAge(3650, 0), true);
  assert.equal(withinMaxAge(3650, -1), true);
});

test('withinMaxAge: 解析失败时保留（不误杀）', () => {
  assert.equal(withinMaxAge(null, 30), true);
  assert.equal(withinMaxAge(undefined, 30), true);
  assert.equal(withinMaxAge(NaN, 30), true);
});

test('真实卡片文案抽样', () => {
  const samples = ['刚刚', '1周前', '5月前', '8月前', '6月前', '1年前', '3天前'];
  const parsed = samples.map((s) => parseRelativeTime(s));
  assert.equal(parsed.every((x) => x && Number.isFinite(x.days)), true);
  // 30 天内只应留下「刚刚 / 1周前 / 3天前」
  const kept = samples.filter((s, i) => withinMaxAge(parsed[i].days, 30));
  assert.deepEqual(kept, ['刚刚', '1周前', '3天前']);
});
