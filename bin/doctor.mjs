#!/usr/bin/env node
// 环境体检：只探测，不调用 AI（不消耗额度）。
import fs from 'node:fs';
import { config, resolveBackend } from '../src/config.mjs';
import { probeBackends } from '../src/backends.mjs';

const rows = [];
const add = (item, ok, detail) => rows.push({ item, ok, detail });

add('Node 版本', Number(process.versions.node.split('.')[0]) >= 22, process.versions.node);
add('平台', true, `${process.platform} ${process.arch}`);

const backends = probeBackends();
for (const [name, info] of Object.entries(backends)) {
  add(`CLI ${name}`, info.available, info.available ? info.entry : '未找到');
}

// 默认后端是否可解析
try {
  const loc = resolveBackend(config.backend);
  add(`默认后端 ${config.backend}`, !!loc, loc ? 'ok' : '不可用');
} catch (e) {
  add(`默认后端 ${config.backend}`, false, e.message);
}

// 工作目录可写
try {
  fs.mkdirSync(config.workDir, { recursive: true });
  const probe = `${config.workDir}/.write-probe`;
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
  add('AI 工作目录可写', true, config.workDir);
} catch (e) {
  add('AI 工作目录可写', false, e.message);
}

add('端口', config.port > 1024, String(config.port));

const w = Math.max(...rows.map((r) => r.item.length)) + 2;
console.log('\n环境体检\n' + '-'.repeat(w + 40));
for (const r of rows) {
  console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.item.padEnd(w)} ${r.detail}`);
}
const failed = rows.filter((r) => !r.ok);
console.log('-'.repeat(w + 40));
console.log(`${rows.length - failed.length}/${rows.length} 通过`);
process.exit(failed.length ? 1 : 0);
