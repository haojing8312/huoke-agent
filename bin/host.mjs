#!/usr/bin/env node
// 启动 Electron 抖音会话宿主。
//
//   node bin/host.mjs
//
// 注意：本机全局设置了 ELECTRON_RUN_AS_NODE=1，若不清除，electron 会退化成
// 纯 Node（--version 返回 Node 版本而非 30.5.1），窗口根本不会出现。
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

if (!fs.existsSync(electronBin)) {
  console.error(`未找到 Electron: ${electronBin}`);
  console.error('请先执行: npm install electron@30.5.1');
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // 关键：否则 Electron 变成纯 Node

const entry = path.join(ROOT, 'src', 'host', 'main.cjs');

// 为什么要 --no-sandbox：
//   本机（以及很多把进程塞进 Windows Job Object 的终端/CI 环境）不允许 Chromium
//   子进程 CREATE_BREAKAWAY_FROM_JOB，沙箱初始化失败时 Electron 会直接以
//   STATUS_BREAKPOINT(0x80000003 / 退出码 2147483651) 中止，且一行日志都不打印。
//   设置 HUOKE_NO_SANDBOX=0 可关闭该标志（如果宿主能正常启动就不需要它）。
const args = [entry];
if (env.HUOKE_NO_SANDBOX !== '0' && env.ALISHAN_NO_SANDBOX !== '0') {
  args.push('--no-sandbox');
}

console.log(`启动 Electron: ${electronBin}`);
console.log(`入口: ${entry}`);
console.log(`参数: ${args.slice(1).join(' ') || '(无)'}`);

const child = spawn(electronBin, args, {
  cwd: ROOT,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('exit', (code, signal) => {
  console.log(`Electron 退出 code=${code} signal=${signal}`);
  process.exit(code ?? 0);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => child.kill());
}
