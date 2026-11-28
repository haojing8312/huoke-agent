// 离线网关的 AI 后端隔离：
// 父进程环境里即使有 HUOKE_BACKEND=codex / HUOKE_CODEX_ENTRY，测试网关也必须只用模拟 CLI。
// 这里用一个「真实 CLI 哨兵」证明它没有被拉起：只要被调用就会写 marker 并以非 0 退出。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getJson, makeTempDir, postJson, readAiCalls, startGateway } from '../tools/testkit/gateway.mjs';

let tempDir;
let gw;

after(async () => {
  await gw?.stop();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* 临时目录可能仍被占用，留在 .tmp 里不影响 */
  }
});

test('离线网关固定模拟 AI：父环境 HUOKE_BACKEND=codex 也不调用真实 CLI', async () => {
  tempDir = makeTempDir('ai-iso');
  const marker = path.join(tempDir, 'real-cli-called.txt');
  const sentinel = path.join(tempDir, 'real-codex-sentinel.mjs');
  fs.writeFileSync(
    sentinel,
    [
      "import fs from 'node:fs';",
      "fs.appendFileSync(process.env.REAL_CLI_MARKER || '', 'called\\n');",
      'process.exit(2);',
      '',
    ].join('\n'),
    'utf8',
  );

  const saved = {
    HUOKE_BACKEND: process.env.HUOKE_BACKEND,
    HUOKE_CODEX_ENTRY: process.env.HUOKE_CODEX_ENTRY,
  };
  process.env.HUOKE_BACKEND = 'codex';
  process.env.HUOKE_CODEX_ENTRY = sentinel;
  try {
    gw = await startGateway({
      tempDir,
      hostUrl: 'http://127.0.0.1:1',
      env: { REAL_CLI_MARKER: marker },
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  const health = await getJson(`${gw.url}/health`);
  assert.equal(health.json.defaultBackend, 'codebuddy', '网关后端应被测试脚手架固定为模拟 codebuddy');

  const r = await postJson(`${gw.url}/api/ai/judge-comment`, { comment: '这个多少钱一套？' }, 60_000);
  assert.equal(r.status, 200, `模拟 AI 应正常返回，实际 ${r.status}: ${JSON.stringify(r.json)}`);
  assert.equal(fs.existsSync(marker), false, '真实 CLI 哨兵不应被调用');

  const calls = readAiCalls(tempDir);
  assert.equal(calls.length, 1, '请求应由模拟 CLI 处理并留下日志');
  assert.equal(calls[0].kind, 'single');
});
