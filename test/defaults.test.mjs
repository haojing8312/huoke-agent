// 采集默认配置的测试：数值对齐原版 Fp()/D5()。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_DEFAULTS,
  MAX_COMMENTS_HARD_CAP,
  normalizeTaskConfig,
  rangeToDays,
  pickInRange,
  pickVideoCount,
  pickStaySeconds,
  commentMaxAgeDays,
  videoMaxAgeDays,
} from '../src/pipeline/defaults.mjs';

test('默认值与原版一致', () => {
  const c = normalizeTaskConfig({});
  assert.equal(c.videoMin, 50);
  assert.equal(c.videoMax, 60);
  assert.equal(c.stayMin, 7);
  assert.equal(c.stayMax, 10);
  assert.equal(c.intervalMin, 300);
  assert.equal(c.intervalMax, 600);
  assert.equal(c.maxCommentsPerVideo, 200);
  assert.equal(c.commentTimeFilter, '3d');
  assert.equal(c.searchVideoTimeFilter, 'all');
  assert.equal(c.searchVideoTimeCustomValue, 30);
  assert.equal(c.commentIntentMatchMode, 'ai');
  assert.equal(c.minIntentScore, 60);
  assert.equal(c.intentionKeywords, '多少钱，怎么做，怎么联系');
});

test('区间自动纠正 min<=max', () => {
  const c = normalizeTaskConfig({ videoMin: 80, videoMax: 20 });
  assert.equal(c.videoMin, 20);
  assert.equal(c.videoMax, 80);

  const s = normalizeTaskConfig({ stayMin: 30, stayMax: 5 });
  assert.equal(s.stayMin, 5);
  assert.equal(s.stayMax, 30);
});

test('抓取上限夹在 [0, 2000]', () => {
  assert.equal(normalizeTaskConfig({ maxCommentsPerVideo: 0 }).maxCommentsPerVideo, 0);
  assert.equal(normalizeTaskConfig({ maxCommentsPerVideo: -5 }).maxCommentsPerVideo, 0);
  assert.equal(normalizeTaskConfig({ maxCommentsPerVideo: 99999 }).maxCommentsPerVideo, MAX_COMMENTS_HARD_CAP);
  assert.equal(MAX_COMMENTS_HARD_CAP, 2000);
});

test('非法枚举值回落到默认', () => {
  assert.equal(normalizeTaskConfig({ commentTimeFilter: '乱写' }).commentTimeFilter, '3d');
  assert.equal(normalizeTaskConfig({ searchVideoTimeFilter: 'xx' }).searchVideoTimeFilter, 'all');
  assert.equal(normalizeTaskConfig({ commentIntentMatchMode: 'zzz' }).commentIntentMatchMode, 'ai');
  assert.equal(normalizeTaskConfig({ commentIntentMatchMode: 'keyword' }).commentIntentMatchMode, 'keyword');
});

test('rangeToDays: 选项换算', () => {
  assert.equal(rangeToDays('all'), 0);
  assert.equal(rangeToDays('1d'), 1);
  assert.equal(rangeToDays('3d'), 3);
  assert.equal(rangeToDays('7d'), 7);
  assert.equal(rangeToDays('180d'), 180);
  assert.equal(rangeToDays('custom', 45), 45);
  assert.equal(rangeToDays('custom', 0), 1);
  assert.equal(rangeToDays('unknow'), 0);
});

test('pickInRange: 落在闭区间且可注入随机源', () => {
  assert.equal(pickInRange(5, 5), 5);
  assert.equal(pickInRange(50, 60, () => 0), 50);
  assert.equal(pickInRange(50, 60, () => 0.999999), 60);
  for (let i = 0; i < 200; i++) {
    const v = pickInRange(50, 60);
    assert.ok(v >= 50 && v <= 60, `越界: ${v}`);
  }
});

test('pickVideoCount / pickStaySeconds 用各自区间', () => {
  const c = normalizeTaskConfig({});
  assert.equal(pickVideoCount(c, () => 0), 50);
  assert.equal(pickVideoCount(c, () => 0.999999), 60);
  assert.equal(pickStaySeconds(c, () => 0), 7);
  assert.equal(pickStaySeconds(c, () => 0.999999), 10);
});

test('commentMaxAgeDays / videoMaxAgeDays', () => {
  const c = normalizeTaskConfig({});
  assert.equal(commentMaxAgeDays(c), 3, '评论时间默认 3 天');
  assert.equal(videoMaxAgeDays(c), 0, '视频发布时间默认不限');

  const c2 = normalizeTaskConfig({ searchVideoTimeFilter: 'custom', searchVideoTimeCustomValue: 30 });
  assert.equal(videoMaxAgeDays(c2), 30);
});

test('TASK_DEFAULTS 是不可变快照', () => {
  assert.equal(Object.isFrozen(TASK_DEFAULTS), true);
});
