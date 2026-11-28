// 视频标题过滤的测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseKeywordList,
  titlePasses,
  filterVideosByTitle,
  dropCommentsOfVideos,
} from '../src/pipeline/video-filter.mjs';

test('parseKeywordList: 逗号/顿号/换行/竖线都能分', () => {
  assert.deepEqual(parseKeywordList('报名,招生、营地\n价格|费用'), ['报名', '招生', '营地', '价格', '费用']);
  assert.deepEqual(parseKeywordList(' a , ,b '), ['a', 'b']);
  assert.deepEqual(parseKeywordList(['x', ' y ']), ['x', 'y']);
  assert.deepEqual(parseKeywordList(''), []);
  assert.deepEqual(parseKeywordList(null), []);
});

test('titlePasses: 排除词优先', () => {
  const r = titlePasses('铁柱带学员报名减肥营', { include: ['报名'], exclude: ['铁柱'] });
  assert.equal(r.pass, false);
  assert.match(r.reason, /exclude:铁柱/);
});

test('titlePasses: 包含词至少命中一个', () => {
  assert.equal(titlePasses('封闭式减肥营招生中', { include: ['报名', '招生'] }).pass, true);
  assert.equal(titlePasses('韩国健身真人秀片段', { include: ['报名', '招生'] }).pass, false);
  // 空包含 = 不限制
  assert.equal(titlePasses('随便什么标题', { include: [] }).pass, true);
});

test('titlePasses: 不区分大小写', () => {
  assert.equal(titlePasses('AI 数字人实战', { include: ['ai'] }).pass, true);
  assert.equal(titlePasses('AI 数字人实战', { exclude: ['Ai 数字人'] }).pass, false);
});

test('filterVideosByTitle: 统计保留与丢弃', () => {
  const videos = [
    { id: 'v1', title: '减肥营招生：30天封闭式训练' },
    { id: 'v2', title: '铁柱又教育学员了' },
    { id: 'v3', title: '减脂营报名入口' },
  ];
  const r = filterVideosByTitle(videos, { includeKeywords: '报名,招生', excludeKeywords: '铁柱' });
  assert.deepEqual(r.kept.map((v) => v.id), ['v1', 'v3']);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].video.id, 'v2');
});

test('filterVideosByTitle: 两个都空 = 全保留', () => {
  const videos = [{ id: 'a', title: 'x' }, { id: 'b', title: 'y' }];
  const r = filterVideosByTitle(videos, {});
  assert.equal(r.kept.length, 2);
  assert.equal(r.dropped.length, 0);
});

test('filterVideosByTitle: 空输入安全', () => {
  assert.deepEqual(filterVideosByTitle(null, {}).kept, []);
  assert.deepEqual(filterVideosByTitle([], { includeKeywords: 'x' }).kept, []);
});

test('dropCommentsOfVideos: 丢掉被过滤视频的评论', () => {
  const comments = [
    { videoId: 'v1', text: 'a' },
    { videoId: 'v2', text: 'b' },
    { videoId: 'v1', text: 'c' },
    { videoId: '', text: 'd' },
  ];
  const r = dropCommentsOfVideos(comments, ['v1']);
  assert.deepEqual(r.kept.map((c) => c.text), ['a', 'c', 'd']);
  assert.equal(r.dropped, 1);
});

test('dropCommentsOfVideos: 保留集为空时不误杀', () => {
  const comments = [{ videoId: 'v1' }, { videoId: 'v2' }];
  assert.equal(dropCommentsOfVideos(comments, []).kept.length, 2);
});
