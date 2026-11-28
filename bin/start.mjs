#!/usr/bin/env node
// 启动本地 AI 网关。
import { config } from '../src/config.mjs';
import { log } from '../src/core.mjs';
import { probeBackends } from '../src/backends.mjs';
import { start } from '../src/server.mjs';

const backends = probeBackends();
const usable = Object.entries(backends).filter(([, v]) => v.available).map(([k]) => k);

if (!usable.length) {
  log('error', '未找到任何可用 AI CLI（codebuddy / codex）');
  log('info', '可通过 HUOKE_CODEBUDDY_ENTRY / HUOKE_CODEX_ENTRY 指定可执行入口');
  process.exit(2);
}
if (!usable.includes(config.backend)) {
  log('warn', `默认后端 ${config.backend} 不可用，回退到 ${usable[0]}`);
  config.backend = usable[0];
}

log('info', '可用后端', usable);
const { server, url } = await start();

const shutdown = (sig) => {
  log('info', `收到 ${sig}，关闭中`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

console.log('');
console.log(`  AI 网关: ${url}`);
console.log(`  健康检查: ${url}/health`);
console.log(`  OpenAI 兼容: ${url}/v1/chat/completions`);
console.log('');
