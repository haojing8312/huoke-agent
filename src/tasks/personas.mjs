// 智能体（persona）：对齐原版内置行业人设。
//
// 原版把「我方是谁、卖什么、怎么判断意向」放在 persona 里，
// 判定提示词本身保持通用（只讲购买意图和需求强度）。
// 这里同样：persona 提供业务上下文，prompt 决定怎么判。
import { randomUUID as uuid } from 'node:crypto';

/** 原版内置的行业人设（名称与意图对齐，文案自有）。 */
export const BUILTIN_PERSONAS = [
  {
    id: 'persona_default_1',
    name: '通用业务顾问',
    identity: '我是业务顾问，帮客户判断需求并给方案',
    goal: '识别评论里真实的购买意向与需求强度',
    style: '冷静、客观、口语化',
    prompt: '',
  },
  {
    id: 'persona_builtin_renovation',
    name: '装修 / 定制',
    identity: '我是装修与全屋定制设计师，接家装、旧房改造、柜体定制',
    goal: '找出正在装修、准备装修、问报价或要案例的业主',
    style: '专业、给具体建议、不夸大',
    prompt: '',
  },
  {
    id: 'persona_builtin_education',
    name: '教育培训',
    identity: '我是教育培训老师，做职业技能与考证辅导',
    goal: '找出想学技能、想考证、问课程和费用的学员',
    style: '耐心、讲清路径、不承诺包过',
    prompt: '',
  },
  {
    id: 'persona_builtin_beauty',
    name: '美业',
    identity: '我是美业门店主理人，做皮肤管理与轻医美',
    goal: '找出问项目、问价格、想改善皮肤问题的本地客户',
    style: '温和、专业、不贬低同行',
    prompt: '',
  },
  {
    id: 'persona_builtin_auto',
    name: '汽车',
    identity: '我是汽车销售顾问，做新车与二手车',
    goal: '找出问车型、问落地价、准备买车的客户',
    style: '直接、给配置对比、不催单',
    prompt: '',
  },
  {
    id: 'persona_builtin_realestate',
    name: '房产',
    identity: '我是房产经纪人，做新房与二手房',
    goal: '找出问楼盘、问首付、准备看房的客户',
    style: '务实、给数据、不虚假承诺',
    prompt: '',
  },
];

const rowToPersona = (r) => {
  let raw = {};
  try {
    raw = JSON.parse(r.raw_data || '{}');
  } catch {
    raw = {};
  }
  return {
    id: r.id,
    name: r.name,
    identity: raw.identity || r.description || '',
    goal: raw.goal || '',
    style: raw.style || '',
    // 只用 raw 里的 prompt；system_prompt 是拼出来的，回退会导致内容重复展示
    prompt: raw.prompt || '',
    builtin: raw.builtin === true,
    updatedAt: r.updated_at,
  };
};

export function listPersonas(db) {
  return db
    .prepare('SELECT * FROM ai_agents ORDER BY updated_at DESC')
    .all()
    .map(rowToPersona);
}

export function savePersona(db, input = {}) {
  const id = String(input.id || '').trim() || uuid();
  const name = String(input.name || '').trim() || '未命名智能体';
  const persona = {
    identity: String(input.identity || '').trim(),
    goal: String(input.goal || '').trim(),
    style: String(input.style || '').trim(),
    prompt: String(input.prompt || '').trim(),
    builtin: input.builtin === true,
  };
  const now = Date.now();
  const exist = db.prepare('SELECT id FROM ai_agents WHERE id = ?').get(id);
  const rawData = JSON.stringify(persona);
  const systemPrompt = [persona.identity, persona.goal, persona.style, persona.prompt]
    .filter(Boolean)
    .join('\n');

  if (exist) {
    db.prepare(
      'UPDATE ai_agents SET name = ?, description = ?, system_prompt = ?, updated_at = ?, raw_data = ? WHERE id = ?',
    ).run(name, persona.identity, systemPrompt, now, rawData, id);
  } else {
    db.prepare(
      'INSERT INTO ai_agents (id, name, description, system_prompt, model, updated_at, raw_data) VALUES (?,?,?,?,?,?,?)',
    ).run(id, name, persona.identity, systemPrompt, '', now, rawData);
  }
  return rowToPersona(db.prepare('SELECT * FROM ai_agents WHERE id = ?').get(id));
}

export function deletePersona(db, id) {
  const r = db.prepare('DELETE FROM ai_agents WHERE id = ?').run(String(id));
  return r.changes > 0;
}

/** 首次访问时把内置人设写入库（幂等）。 */
export function ensureBuiltinPersonas(db) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM ai_agents').get().n;
  if (n > 0) return;
  for (const p of BUILTIN_PERSONAS) {
    savePersona(db, { ...p, builtin: true });
  }
}

/**
 * 把一个 persona 变成判定用的「我方业务」描述。
 * 没有 persona 时返回空串（= 不限定行业，按通用标准判）。
 */
export function personaToBusiness(persona) {
  if (!persona) return '';
  const parts = [];
  if (persona.identity) parts.push(persona.identity);
  if (persona.goal) parts.push('目标：' + persona.goal);
  if (persona.style) parts.push('风格：' + persona.style);
  return parts.join('；');
}
