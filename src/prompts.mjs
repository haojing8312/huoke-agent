// 获客域提示词与结构化输出契约。
// 关键设计：输出模板由 SCHEMAS **自动生成**，保证「要求模型输出的形状」
// 与「校验用的契约」永远同源，不会写文档时漏字段。

export const SCHEMAS = {
  commentIntent: {
    type: 'object',
    required: ['isLead', 'intent', 'confidence', 'reason'],
    properties: {
      isLead: { type: 'boolean', description: '是否为意向线索（只有 high / medium 才算 true）' },
      intent: {
        type: 'string',
        enum: ['high', 'medium', 'low', 'none'],
        description:
          'high=明确购买意愿（询价/要链接/要联系方式/说我有需要）；medium=明确说出自己的具体需求或痛点；low=纯学习索取（教程/资料/求带/怎么学）；none=无关/广告/符号表情',
      },
      confidence: { type: 'number', description: '0~1 的置信度' },
      reason: { type: 'string', description: '一句话判定依据' },
      suggestedReply: { type: 'string', description: '≤40 字的自然回复' },
      keywords: { type: 'array', items: { type: 'string' }, description: '命中的关键词' },
    },
  },
  // 批量判定：一次判 10 条，返回结果数组（原版 ai-intelligent-analyze-batch）
  commentIntentBatch: {
    type: 'object',
    required: ['results'],
    properties: {
      results: {
        type: 'array',
        description: '与输入评论一一对应、顺序一致的判定数组',
        items: {
          type: 'object',
          required: ['index', 'isLead', 'intent', 'confidence', 'reason'],
          properties: {
            index: { type: 'number', description: '对应输入的序号（从 0 开始）' },
            isLead: { type: 'boolean', description: '只有 high / medium 才是 true' },
            intent: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
            confidence: { type: 'number', description: '0~1' },
            reason: { type: 'string', description: '一句话判定依据' },
            suggestedReply: { type: 'string', description: '≤40 字的自然回复，可留空' },
            keywords: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
  leadScore: {
    type: 'object',
    required: ['score', 'tier', 'reason'],
    properties: {
      score: { type: 'number', description: '0~100 的获客价值分' },
      tier: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: 'A≥80 B:60-79 C:40-59 D<40' },
      reason: { type: 'string', description: '一句话评分依据' },
      tags: { type: 'array', items: { type: 'string' }, description: '画像标签' },
      nextAction: { type: 'string', description: '下一步动作' },
    },
  },
  dmReply: {
    type: 'object',
    required: ['reply', 'tone'],
    properties: {
      reply: { type: 'string', description: '≤60 字的口语化回复' },
      tone: { type: 'string', description: '语气描述' },
      followUp: { type: 'string', description: '后续可追的一句' },
    },
  },
};

/** 由 schema 生成示例值，用于给模型一个可直接照抄的骨架。 */
function sampleValue(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum)) return s.enum[0];
  if (Array.isArray(s.type)) return sampleValue({ ...s, type: s.type[0] });
  switch (s.type) {
    case 'boolean':
      return true;
    case 'number':
    case 'integer':
      return 1;
    case 'string':
      return '示例文本';
    case 'array':
      return [sampleValue(s.items) ?? '示例'];
    case 'object':
      return sampleObject(s);
    default:
      return null;
  }
}

function sampleObject(s) {
  const out = {};
  for (const [k, sub] of Object.entries(s.properties || {})) out[k] = sampleValue(sub);
  return out;
}

/** 把 schema 变成「必须严格照抄的 JSON 骨架 + 字段约束」。 */
export function schemaTemplate(schema) {
  const skeleton = JSON.stringify(sampleObject(schema), null, 2);
  const constraints = [];
  for (const [k, s] of Object.entries(schema.properties || {})) {
    const bits = [];
    if (s.type) bits.push(`类型 ${s.type}`);
    if (Array.isArray(s.enum)) bits.push(`必须取 ${s.enum.map((v) => JSON.stringify(v)).join(' | ')}`);
    if (s.description) bits.push(s.description);
    constraints.push(`- ${k}: ${bits.join('；')}`);
  }
  return `【输出 JSON 骨架】只输出这个对象，字段名必须完全一致：\n${skeleton}\n\n【字段约束】\n${constraints.join('\n')}`;
}

const SYSTEM = `你是抖音获客助手的判定引擎。硬性规则：
1. 只输出一个 JSON 对象。禁止解释、禁止 Markdown 围栏、禁止额外前后缀。
2. 字段名与 JSON 骨架完全一致，必填字段一个都不能少。
3. 判断基于文本证据，不确定时给保守取值，不要编造。`;

function build(task, payload, schema) {
  return `${SYSTEM}\n\n【任务】${task}\n\n【输入】\n${JSON.stringify(payload, null, 2)}\n\n${schemaTemplate(schema)}`;
}

export const PROMPTS = {
  /**
   * 评论意向判定。
   *
   * 为什么行业要可配置：原版的提示词是**通用**的（只讲购买意图和需求强度），
   * 行业上下文来自账号绑定的「智能体（persona）」。把行业写死在提示词里，
   * 换个关键词（比如搜「健身」）就会拿错的行业标准去判，全部判成「无关」。
   *
   * @param {object} payload
   * @param {object} [payload.comment]
   * @param {string} [payload.videoTitle]
   * @param {string} [payload.keyword]
   * @param {string} [payload.business] 我方业务描述（可选；空=不限定行业）
   */
  commentIntent(payload = {}) {
    const business = String(payload.business || '').trim();
    const personaPrompt = String(payload.personaPrompt || '').trim();
    const lines = ['判断这条抖音评论是否值得作为「获客线索」跟进。'];

    if (business) {
      lines.push(
        '',
        '【我方业务】' + business,
        '判断这个评论的人是否**可能成为我方客户**：与业务相关的需求才算线索，',
        '与业务无关的闲聊即使情绪强烈也不算。',
      );
    } else {
      lines.push(
        '',
        '【未配置业务描述】',
        '只按「购买 / 咨询意愿」本身判断，不要引入任何具体行业假设：',
        '评论里出现询价、要联系方式、要下单、说明自己在找方案，才算线索；',
        '纯闲聊、纯学习索取、与交易无关的讨论不算。',
      );
    }

    if (personaPrompt) {
      lines.push('', '【人设附加提示】' + personaPrompt, '把这条提示作为本次判定的补充口径。');
    }

    lines.push(
      '',
      '【核心判据】看评论者有没有「对外求助 / 找人做 / 选型」的动作，',
      '不要看他有没有描述痛苦。描述痛苦的人绝大多数只是倾诉，不会买东西。',
      '',
      '【分级标准】宁可漏判，不要把倾诉党误判成线索。',
      '- high：明确表达购买或成交意愿。询价、要链接、要联系方式、问价格，',
      '        或直接说「我有需要」「怎么买」「多少钱」「加我」「私信我」「给我报个价」。',
      '- medium：明确对外求助或选型，但没有直接谈钱。',
      '          例如「能不能帮我做」「有推荐的吗」「哪个好」「想找人带/指导」',
      '          「你们在哪个城市」「能教我吗，付费也行」。',
      '- low：只描述自己的处境、痛苦、病情、情绪，或转述家人朋友的情况，',
      '       没有任何对外求助或选型动作。例如「我好胖好难受」「我老公打呼噜」',
      '       「我月经乱了」「我姐三百斤」「你说得对，我也这样」。',
      '       纯学习 / 白嫖类请求也归 low：例如「教程」「求资料」「求带」「怎么学」。',
      '- none：无意义符号、纯表情、@别人、广告、与业务无关的闲谈。',
      '',
      '【硬规则】',
      '1. 只描述自身痛苦、病情、情绪、家人情况的，一律 low，isLead=false。',
      '   共鸣不等于需求，这类人不买。',
      '2. 纯学习诉求（教程/求资料/求带/怎么学）一律 low，isLead=false。',
      '3. 只有当评论里另有询价、要联系方式、或明确的「找人做/选型」动作时才算线索。',
      '4. 不要因为评论长、情绪强就升 medium；不要因为话题相关就升 medium。',
      '5. 「做成这个效果要多少钱」「能帮我做一个吗」属于业务需求 → medium 或 high。',
      '6. isLead 只在 high / medium 时为 true。',
    );

    return build(lines.join('\n'), payload, SCHEMAS.commentIntent);
  },

  /**
   * 批量判定（对齐原版 ai-intelligent-analyze-batch）：一次给 N 条评论，要求按 index 返回数组。
   * 这样 N 条评论只花一次 AI 调用的时间。
   */
  commentIntentBatch(payload = {}) {
    const items = Array.isArray(payload.items) ? payload.items : [];
    const business = String(payload.business || '').trim();
    const personaPrompt = String(payload.personaPrompt || '').trim();
    const keyword = String(payload.keyword || '').trim();

    const head = [
      '逐条判断下面 ' + items.length + ' 条抖音评论是否值得作为「获客线索」跟进。',
      '',
      business
        ? '【我方业务】' + business + '\n判断这些人是否可能成为我方客户。'
        : '【未配置业务描述】只按「购买 / 咨询意愿」本身判断，不要引入任何具体行业假设。',
      '',
    ];

    if (personaPrompt) head.push('【人设附加提示】' + personaPrompt, '');
    if (keyword) {
      head.push('【搜索关键词】' + keyword, '这些评论来自该关键词下的视频，判断时结合词义。', '');
    }

    head.push(
      '【核心判据】看有没有「对外求助 / 找人做 / 选型」的动作，不要看有没有描述痛苦。',
      '【分级】high=明确询价/要联系方式/要下单；',
      'medium=明确对外求助或选型但没谈钱（能不能帮我做/有推荐吗/哪个好/想找人指导/你们在哪个城市）；',
      'low=只描述自身痛苦、病情、情绪或转述他人情况（我好胖好难受/我老公打呼噜/我月经乱了/我姐三百斤）；',
      '      纯学习索取（教程/求资料/求带/怎么学）也算 low；',
      'none=无意义/广告/纯闲聊。',
      '【硬规则】只描述痛苦或纯学习诉求，一律 low 且 isLead=false；isLead 只在 high/medium 时为 true。',
      '',
      '【待判评论】',
    );

    const lines = items.map((it, i) => {
      const text = String(it?.text ?? '').replace(/\s+/g, ' ').slice(0, 200);
      const title = String(it?.videoTitle ?? '').slice(0, 40);
      return i + '. ' + text + (title ? '   （视频：' + title + '）' : '');
    });

    head.push(...lines, '', '【输出要求】results 数组长度必须等于 ' + items.length + '，index 从 0 到 ' + (items.length - 1) + '，顺序一致，不要漏项。');

    return build(head.join('\n'), { items, keyword, business, personaPrompt }, SCHEMAS.commentIntentBatch);
  },

  leadScore(payload) {
    return build('给这个抖音账号做获客价值评分，并给出下一步动作。', payload, SCHEMAS.leadScore);
  },

  dmReply(payload) {
    return build(
      '以给定人格生成一条抖音私信回复。要求口语化、不夸大承诺、不索要敏感信息。',
      payload,
      SCHEMAS.dmReply,
    );
  },

  /** OpenAI 兼容端点用：直接回答，不要求 JSON。 */
  chat({ messages }) {
    const sys = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    const conv = messages
      .filter((m) => m.role !== 'system')
      .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`)
      .join('\n');
    return `${sys ? sys + '\n\n' : ''}${conv}\n\n【要求】直接用中文回答，不要输出 JSON，不要复述问题。`;
  },

  /** 纠错重试时用：把上一次的违规输出原样回传。 */
  repair({ originalPrompt, previousText, missing }) {
    return `${originalPrompt}\n\n【上一次输出不合格】\n${previousText}\n\n【问题】${missing}\n\n【要求】严格按上面的 JSON 骨架重新输出，只输出 JSON。`;
  },
};
