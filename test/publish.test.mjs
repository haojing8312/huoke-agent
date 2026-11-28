// 作品发布编排测试：假 client，不联网、不发布。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preparePublish } from '../src/tasks/publish.mjs';

function fakeClient(script = []) {
  const calls = [];
  let i = 0;
  return {
    calls,
    async publish(p) {
      calls.push(p);
      return script[i++] ?? { ok: true, probe: { editReady: true } };
    },
  };
}

test('默认 dryRun：强制降级为 open，不填不提交', async () => {
  const c = fakeClient();
  const r = await preparePublish({
    client: c,
    stage: 'submit',
    title: '标题',
    description: '正文',
    dryRun: true,
    confirm: true,
  });

  assert.equal(r.mode, 'dryrun');
  assert.equal(r.stage, 'open');
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].stage, 'open');
});

test('非 dryRun 且 stage=submit 但未 confirm：拒绝且不发起调用', async () => {
  const c = fakeClient();
  await assert.rejects(
    () => preparePublish({ client: c, stage: 'submit', dryRun: false, confirm: false }),
    /confirm/,
  );
  assert.equal(c.calls.length, 0, '拒绝时不应调用宿主');
});

test('非 dryRun 的 fill：透传标题与正文', async () => {
  const c = fakeClient([{ ok: true, filled: { title: { ok: true }, description: '正文' } }]);
  const r = await preparePublish({
    client: c,
    stage: 'fill',
    title: '我的标题',
    description: '我的正文',
    dryRun: false,
  });

  assert.equal(r.stage, 'fill');
  assert.equal(r.ok, true);
  assert.equal(c.calls[0].stage, 'fill');
  assert.equal(c.calls[0].title, '我的标题');
  assert.equal(c.calls[0].description, '我的正文');
  assert.equal(c.calls[0].confirm, false);
});

test('素材未就绪：submit 被宿主拒绝，原样带回 code', async () => {
  const c = fakeClient([
    { ok: false, code: 'NOT_UPLOAD_READY', message: '素材未就绪，拒绝提交（processing=true assetReady=false）' },
  ]);
  const r = await preparePublish({
    client: c,
    stage: 'submit',
    title: 't',
    description: 'd',
    dryRun: false,
    confirm: true,
  });

  assert.equal(r.ok, false);
  assert.equal(r.code, 'NOT_UPLOAD_READY');
  assert.match(r.message, /素材未就绪/);
});

test('提交成功：带回明确回执', async () => {
  const c = fakeClient([{ ok: true, submitted: true, receipt: { ok: true, kind: '发布成功' } }]);
  const r = await preparePublish({
    client: c,
    stage: 'submit',
    title: 't',
    description: 'd',
    dryRun: false,
    confirm: true,
  });

  assert.equal(r.ok, true);
  assert.deepEqual(r.receipt, { ok: true, kind: '发布成功' });
  assert.equal(c.calls[0].confirm, true);
});

test('无回执（pending）视为未成功', async () => {
  const c = fakeClient([
    { ok: false, code: 'RECEIPT_PENDING', message: '未拿到成功回执（pending）', receipt: { ok: null, kind: 'pending' } },
  ]);
  const r = await preparePublish({
    client: c,
    stage: 'submit',
    dryRun: false,
    confirm: true,
  });

  assert.equal(r.ok, false);
  assert.equal(r.code, 'RECEIPT_PENDING');
});
