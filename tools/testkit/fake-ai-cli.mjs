// 模拟 codebuddy CLI，供 HTTP 级测试把「真实 AI 调用」换成确定输出。
//
// 用法：gateway 启动前把 HUOKE_CODEBUDDY_ENTRY 指到本文件；
// 每次调用把收到的提示词关键信息追加到 FAKE_AI_LOG（JSONL），
// 测试据此断言「业务描述是否抵达模型」「三条评论是否一次批提交」。
//
// 输出必须符合 src/prompts.mjs 的 SCHEMAS，否则网关会纠错重试。
import fs from 'node:fs';

// 只在被 codebuddy 后端拉起时工作（命令行带 -p）。
// node --test 会把 test/ 下的文件都当测试跑，此时直接退出，避免等 stdin 卡住。
if (!process.argv.includes('-p')) process.exit(0);

const logFile = process.env.FAKE_AI_LOG || '';

function extractPayload(prompt) {
  const start = prompt.indexOf('【输入】');
  const end = prompt.indexOf('【输出 JSON 骨架】');
  if (start < 0 || end < 0 || end <= start) return null;
  const raw = prompt.slice(start + '【输入】'.length, end).trim();
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function classify(text) {
  const t = String(text || '');
  if (/预算|报价|想做|怎么卖|多少钱|求链接/.test(t)) {
    return { isLead: true, intent: 'high', confidence: 0.9, reason: '明确询价或表示想做', suggestedReply: '私信给你方案', keywords: ['预算'] };
  }
  if (/承重|家里有|老人|建议|推荐/.test(t)) {
    return { isLead: true, intent: 'medium', confidence: 0.7, reason: '描述具体使用需求', suggestedReply: '可以聊聊尺寸', keywords: ['需求'] };
  }
  if (/教程|资料|怎么学|求带/.test(t)) {
    return { isLead: false, intent: 'low', confidence: 0.8, reason: '纯学习诉求', suggestedReply: '', keywords: [] };
  }
  return { isLead: false, intent: 'none', confidence: 0.8, reason: '普通互动', suggestedReply: '', keywords: [] };
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  input += d;
});
process.stdin.on('end', () => {
  const payload = extractPayload(input) || {};
  const isBatch = Array.isArray(payload.items);
  const items = isBatch ? payload.items : [{ text: payload.comment, videoTitle: payload.videoTitle }];

  if (logFile) {
    const promptKeyword = (input.match(/【搜索关键词】\s*([^\n]*)/) || [])[1] || '';
    fs.appendFileSync(
      logFile,
      JSON.stringify({
        kind: isBatch ? 'batch' : 'single',
        count: items.length,
        business: String(payload.business || ''),
        personaPrompt: String(payload.personaPrompt || ''),
        keyword: String(payload.keyword || ''),
        promptKeyword: String(promptKeyword).trim(),
        texts: items.map((i) => String(i?.text || '')),
        ts: Date.now(),
      }) + '\n',
    );
  }

  let out;
  if (isBatch) {
    let results = items.map((it, index) => ({ index, ...classify(it?.text) }));
    // 业务描述里带「缺项」时故意少返回一条，用来验证「只补缺项」而不是整批重判
    if (String(payload.business || '').includes('缺项')) results = results.slice(0, -1);
    out = { results };
  } else {
    out = classify(payload.comment);
  }
  process.stdout.write(JSON.stringify(out));
});
