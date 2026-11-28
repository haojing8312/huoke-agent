#!/usr/bin/env node
// 提示词探针：直接调用后端，打印模型原始输出与校验结果。
// 用于迭代提示词，不必启动 HTTP 服务、不必跑全套集成测试。
//
//   node bin/probe.mjs intent
//   node bin/probe.mjs score
//   node bin/probe.mjs dm --backend codex
import { config } from '../src/config.mjs';
import { PROMPTS, SCHEMAS } from '../src/prompts.mjs';
import { getBackend } from '../src/backends.mjs';
import { extractJson, validate, latencySince } from '../src/core.mjs';

const argv = process.argv.slice(2);
const task = argv[0] || 'intent';
const backendArg = argv.includes('--backend') ? argv[argv.indexOf('--backend') + 1] : config.backend;

const payloads = {
  intent: {
    comment: '这个怎么卖？多少钱一套，求链接',
    videoTitle: '抖音小店起号实操',
    keyword: '起号',
  },
  score: {
    nickname: '小王',
    signature: '做电商的，想找稳定货源',
    followerCount: 1200,
    videoCount: 35,
    context: '起号',
  },
  dm: {
    persona: { style: '亲切不油腻，像同行', name: '阿泽' },
    history: [],
    incoming: '你好，你那个起号服务怎么收费？',
    goal: '引导对方留下需求',
  },
};

const builders = {
  intent: [PROMPTS.commentIntent, SCHEMAS.commentIntent],
  score: [PROMPTS.leadScore, SCHEMAS.leadScore],
  dm: [PROMPTS.dmReply, SCHEMAS.dmReply],
};

const entry = builders[task];
if (!entry) {
  console.error(`未知任务: ${task}（可选 intent / score / dm）`);
  process.exit(2);
}

const [buildPrompt, schema] = entry;
const prompt = buildPrompt(payloads[task]);
const backend = getBackend(backendArg);

console.log(`后端: ${backendArg}`);
console.log(`提示词长度: ${prompt.length} 字符\n`);

const t0 = process.hrtime.bigint();
const r = await backend.run(prompt, {});
const ms = latencySince(t0);

console.log(`耗时: ${ms} ms`);
console.log('--- 原始输出 ---');
console.log(r.text);
console.log('--- 解析结果 ---');

const parsed = extractJson(r.text);
if (parsed === undefined) {
  console.log('无法解析出 JSON');
  process.exit(1);
}
console.log(JSON.stringify(parsed, null, 2));

const v = validate(parsed, schema);
console.log('--- 契约校验 ---');
console.log(v.ok ? '通过' : '失败: ' + v.errors.join('; '));
process.exit(v.ok ? 0 : 1);
