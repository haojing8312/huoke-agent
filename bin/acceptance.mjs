#!/usr/bin/env node
// 交付验收：按 README 的方式逐条检查这套东西真的能跑。
//
//   node bin/acceptance.mjs          # 离线 + 服务连通（不消耗 AI 额度）
//   node bin/acceptance.mjs --live   # 额外跑一次真站采集（会消耗 AI 调用）
//
// 退出码：0 = 全部通过；1 = 有失败项。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATEWAY = (process.env.HUOKE_GATEWAY || process.env.ALISHAN_GATEWAY) || 'http://127.0.0.1:8790';
const HOST = (process.env.HUOKE_HOST_URL || process.env.ALISHAN_HOST_URL) || 'http://127.0.0.1:8791';
const live = process.argv.includes('--live');

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  const mark = ok === true ? 'PASS' : ok === false ? 'FAIL' : 'SKIP';
  console.log(`  ${mark.padEnd(4)} ${name}${detail ? '  — ' + detail : ''}`);
};

const run = (cmd, args) =>
  spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: 300_000, windowsHide: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, timeoutMs = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ac.signal });
    return { status: r.status, json: r.status < 500 ? await r.json().catch(() => null) : null };
  } finally {
    clearTimeout(t);
  }
}

async function postJson(url, body, timeoutMs = 120_000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  } finally {
    clearTimeout(t);
  }
}

console.log('\n获客智能体 — 交付验收\n' + '='.repeat(60));
console.log(`模式: ${live ? '离线 + 真站' : '离线'}   root: ${ROOT}\n`);

// ── 1. 运行时 ──
console.log('[1] 运行时与工具链');
const major = Number(process.versions.node.split('.')[0]);
record('Node 版本 ≥ 22', major >= 22, `v${process.versions.node}`);

const doctor = run(process.execPath, ['bin/doctor.mjs']);
record('环境体检 doctor', doctor.status === 0, doctor.status === 0 ? '7/7' : (doctor.stdout || '').slice(-160));

const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
record('Electron 运行时存在', fs.existsSync(electronExe), fs.existsSync(electronExe) ? 'electron.exe 就位' : '缺 electron');

// ── 2. 离线测试 ──
console.log('\n[2] 离线测试（不消耗 AI）');
const suites = [
  'test/unit.test.mjs',
  'test/store.test.mjs',
  'test/pipeline.test.mjs',
  'test/collect-options.test.mjs',
  'test/collect-entry.test.mjs',
  'test/gateway-ai-isolation.test.mjs',
  'test/touch.test.mjs',
  'test/monitor.test.mjs',
  'test/follow.test.mjs',
  'test/publish.test.mjs',
];
const t = run(process.execPath, ['--test', ...suites]);
const out = (t.stdout || '') + (t.stderr || '');
const mPass = out.match(/# pass (\d+)/) || out.match(/pass (\d+)/);
const mFail = out.match(/# fail (\d+)/) || out.match(/fail (\d+)/);
const pass = mPass ? Number(mPass[1]) : 0;
const fail = mFail ? Number(mFail[1]) : -1;
record('全部离线测试通过', t.status === 0 && fail === 0 && pass > 0, `pass=${pass} fail=${fail}`);

// ── 3. 数据库与 schema ──
console.log('\n[3] 存储层');
const dbProbe = run(process.execPath, [
  '--input-type=module',
  '-e',
  "import {openDb,tableNames} from './src/store/db.mjs'; const db=openDb(':memory:'); console.log(tableNames(db).length);",
]);
const tableCount = Number((dbProbe.stdout || '').trim());
record('还原的 15 张表可建', tableCount >= 15, `tables=${tableCount}`);

const dataDb = path.join(ROOT, '.data', 'alishan.db');
record('数据文件已生成', fs.existsSync(dataDb), fs.existsSync(dataDb) ? path.relative(ROOT, dataDb) : '尚未运行过任务');

// ── 4. 网关 ──
console.log('\n[4] AI 网关 (8790)');
try {
  const h = await getJson(`${GATEWAY}/health`);
  record('网关健康检查', h.status === 200 && h.json?.ok === true, h.json ? `backend=${h.json.defaultBackend}` : '');
  const backends = h.json?.backends || {};
  const usable = Object.entries(backends).filter(([, v]) => v.available).map(([k]) => k);
  record('至少一个本地 AI CLI 可用', usable.length > 0, usable.join(',') || '无');

  // 前端已换成 React + Ant Design（构建产物 web/dist）：
  // 只校验「页面可访问 + 有挂载点 + 能加载打包脚本」，不再要求旧单文件的特征。
  const dash = await fetch(`${GATEWAY}/`);
  const html = await dash.text();
  const hasRoot = html.includes('id="root"');
  const assetMatch = html.match(/src="\.?\/?(assets\/[^"]+\.js)"/);
  let assetOk = false;
  if (assetMatch) {
    const asset = await fetch(`${GATEWAY}/${assetMatch[1]}`);
    assetOk = asset.status === 200;
  }
  record(
    '看板页面可访问',
    dash.status === 200 && html.includes('获客智能体') && hasRoot && assetOk,
    `status=${dash.status} bytes=${html.length} root=${hasRoot} js=${assetOk}`,
  );

  // 旧版单文件看板保留在 /legacy，作为回退
  const legacy = await fetch(`${GATEWAY}/legacy`);
  const legacyHtml = await legacy.text();
  record(
    '旧版看板回退可用',
    legacy.status === 200 && legacyHtml.length > 10000,
    `status=${legacy.status} bytes=${legacyHtml.length}`,
  );

  const leads = await getJson(`${GATEWAY}/api/leads?limit=1`);
  record('线索接口可用', leads.status === 200 && Array.isArray(leads.json?.data), `HTTP ${leads.status}`);
} catch (err) {
  record('网关健康检查', false, `不可达：${err.message}`);
  record('至少一个本地 AI CLI 可用', false, '网关不可达');
  record('看板页面可访问', false, '网关不可达');
  record('线索接口可用', false, '网关不可达');
}

// ── 5. 抖音宿主 ──
console.log('\n[5] 抖音宿主 (8791)');
try {
  const s = await getJson(`${HOST}/status`, 20_000);
  record('宿主可访问', s.status === 200, `HTTP ${s.status}`);
  record('抖音已登录（cookie 判定）', s.json?.loggedIn === true, s.json?.loggedIn ? '会话 cookie 就位' : '需扫码登录');
} catch (err) {
  record('宿主可访问', false, `不可达：${err.message}`);
  record('抖音已登录（cookie 判定）', false, '宿主不可达');
}

// ── 6. 真站闭环（可选） ──
if (live) {
  console.log('\n[6] 真站闭环（会消耗 AI 调用）');
  try {
    const created = await postJson(`${GATEWAY}/api/tasks`, {
      keyword: '一件代发',
      source: 'electron',
      maxVideos: 1,
      maxComments: 4,
    });
    const runId = created.json?.runId;
    record('提交采集任务', !!runId, runId || `HTTP ${created.status}`);

    if (runId) {
      let final = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 600_000) {
        await sleep(3000);
        const st = await getJson(`${GATEWAY}/api/runs?id=${runId}`);
        if (st.json?.status === 'done' || st.json?.status === 'failed') {
          final = st.json;
          break;
        }
      }
      const s = final?.summary;
      record('任务完成', final?.status === 'done', final?.status || '超时');
      record('采集到真实评论', (s?.comments || 0) > 0, `评论=${s?.comments ?? 0} 视频=${s?.videos ?? 0}`);
      record('AI 判定执行', (s?.judged || 0) > 0, `判定=${s?.judged ?? 0} 线索=${s?.leads ?? 0}`);
      record('判定无契约失败', (s?.errors?.length || 0) === 0, `errors=${s?.errors?.length ?? 0}`);
    }
  } catch (err) {
    record('提交采集任务', false, err.message);
  }
} else {
  console.log('\n[6] 真站闭环   SKIP — 需要 --live 才跑（会消耗 AI 调用）');
}

// ── 汇总 ──
const passed = results.filter((r) => r.ok === true).length;
const failed = results.filter((r) => r.ok === false);
console.log('\n' + '='.repeat(60));
console.log(`通过 ${passed}/${results.length}${failed.length ? `，失败 ${failed.length}:` : ''}`);
for (const f of failed) console.log(`  ✗ ${f.name}  ${f.detail}`);
console.log('');

// 不要用 process.exit()：Windows 上会在句柄回收中途强制退出，
// 触发 libuv 断言 "!(handle->flags & UV_HANDLE_CLOSING)" 并把退出码变成 1。
// 设 exitCode 让事件循环自然结束，退出码才准确。
process.exitCode = failed.length ? 1 : 0;
