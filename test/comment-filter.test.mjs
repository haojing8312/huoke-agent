// 评论时间范围 / 每视频上限的测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterCommentsByTime, capPerVideo } from '../src/pipeline/comment-filter.mjs';

const C = (time, extra = {}) => ({ time, text: 'x', videoId: 'v1', ...extra });

test('filterCommentsByTime: 超出时间窗的被丢弃', () => {
  const list = [C('刚刚'), C('1天前'), C('3天前'), C('5天前'), C('1周前'), C('6月前')];
  const r = filterCommentsByTime(list, 3);
  assert.equal(r.kept.length, 3, '刚刚/1天前/3天前 保留');
  assert.equal(r.dropped, 3);
  assert.equal(r.maxDays, 3);
});

test('filterCommentsByTime: maxDays=0 表示不限', () => {
  const list = [C('1年前'), C('3天前')];
  const r = filterCommentsByTime(list, 0);
  assert.equal(r.kept.length, 2);
  assert.equal(r.dropped, 0);
});

test('filterCommentsByTime: 时间解析不了时保留（不误杀）', () => {
  const list = [C(''), C('优质评论'), C('3天前')];
  const r = filterCommentsByTime(list, 3);
  assert.equal(r.kept.length, 3);
  assert.equal(r.unknown, 2);
});

test('filterCommentsByTime: 空输入安全', () => {
  assert.deepEqual(filterCommentsByTime(null, 3).kept, []);
  assert.deepEqual(filterCommentsByTime([], 3).kept, []);
});

test('capPerVideo: 每个视频各留前 N 条', () => {
  const list = [
    C('1天前', { videoId: 'a', text: 'a1' }),
    C('1天前', { videoId: 'a', text: 'a2' }),
    C('1天前', { videoId: 'a', text: 'a3' }),
    C('1天前', { videoId: 'b', text: 'b1' }),
    C('1天前', { videoId: 'b', text: 'b2' }),
  ];
  const r = capPerVideo(list, 2);
  assert.equal(r.kept.length, 4);
  assert.equal(r.dropped, 1);
  assert.deepEqual(
    r.kept.map((x) => x.text),
    ['a1', 'a2', 'b1', 'b2'],
  );
});

test('capPerVideo: 0 表示不限', () => {
  const list = [C('1天前'), C('1天前')];
  assert.equal(capPerVideo(list, 0).kept.length, 2);
});

test('capPerVideo: 默认 200 条上限下不会被截断（少量数据）', () => {
  const list = Array.from({ length: 50 }, (_, i) => C('1天前', { text: `t${i}` }));
  assert.equal(capPerVideo(list, 200).kept.length, 50);
});
