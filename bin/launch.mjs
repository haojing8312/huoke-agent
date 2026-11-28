// 一键启动：网关 + 自动化窗口 + 打开看板。
// 被「启动获客智能体.bat」调用（bat 保持纯 ASCII，避免 cmd 解析中文错位）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, '.data');
const GW = 'http://127.0.0.1:8790';
const HOST = 'http://127.0.0.1:8791';

const log = (s) => console.log(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function up(url, ms = 1500) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    const r = await fetch(url, { signal: ac.signal });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

function spawnDetached(script, logFile) {
  fs.mkdirSync(DATA, { recursive: true });
  const fd = fs.openSync(path.join(DATA, logFile), 'a');
  const child = spawn(process.execPath, [path.join('bin', script)], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  child.unref();
  return child.pid;
}

function openBrowser(url) {
  try {
    const c = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    c.unref();
    return true;
  } catch {
    return false;
  }
}

log('');
log('============================================');
log('  获客智能体');
log('============================================');
log('');

// 1) 网关
if (await up(`${GW}/health`)) {
  log('[1/3] 本地 AI 网关已在运行，跳过');
} else {
  log('[1/3] 启动本地 AI 网关...');
  spawnDetached('start.mjs', 'gw.log');
}

// 2) 自动化窗口
if (await up(`${HOST}/status`)) {
  log('[2/3] 抖音自动化窗口已在运行，跳过');
} else {
  log('[2/3] 启动抖音自动化宿主（窗口默认隐藏，登录时才会弹出）...');
  spawnDetached('host.mjs', 'host.log');
}

// 3) 等网关就绪
log('[3/3] 等待就绪...');
let ok = false;
for (let i = 0; i < 90; i++) {
  if (await up(`${GW}/health`, 1200)) {
    ok = true;
    break;
  }
  await sleep(1000);
}

if (!ok) {
  log('');
  log('网关没有起来。请查看 .data\\gw.log 的最后几行：');
  log(`  ${path.join(DATA, 'gw.log')}`);
  process.exitCode = 1;
} else {
  log('  网关已就绪');
  log('');
  log('  主窗口正在打开（获客智能体）...');
  process.exitCode = 0;
}

// 主窗口由 Electron 宿主创建，不再另开浏览器
const hostOk = await up(`${HOST}/status`, 3000);
log('');
log(`  抖音自动化窗口: ${hostOk ? '正常（默认隐藏）' : '还在启动中（首次约需 60 秒）'}`);
log('');
log('说明：');
log('  * 主窗口里就是产品界面，所有操作都在那里');
log('  * 需要登录抖音时，点界面右上角「抖音宿主」那一格');
log('  * 用完双击「停止获客智能体.bat」');
log('');
