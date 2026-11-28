// 日志、并发闸门、TTL 缓存、JSON 抽取与极简校验。零依赖。
import crypto from 'node:crypto';
import { config } from './config.mjs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function log(level, msg, meta) {
  const min = config.verbose ? LEVELS.debug : LEVELS.info;
  if (LEVELS[level] < min) return;
  const line = [new Date().toISOString(), level.toUpperCase().padEnd(5), msg];
  if (meta !== undefined) line.push(typeof meta === 'string' ? meta : JSON.stringify(meta));
  (level === 'error' ? console.error : console.log)(line.join(' '));
}

/** 并发闸门：保证同时运行的 CLI 进程数受控。 */
export class Gate {
  constructor(limit) {
    this.limit = Math.max(1, limit | 0);
    this.active = 0;
    this.waiters = [];
  }
  get pending() {
    return this.waiters.length;
  }
  async run(fn) {
    if (this.active >= this.limit) {
      await new Promise((r) => this.waiters.push(r));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

/** 带上限与 TTL 的简单 KV 缓存。 */
export class TtlCache {
  constructor({ ttlMs, max }) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }
  static key(...parts) {
    return crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
  }
  get(k) {
    const e = this.map.get(k);
    if (!e) {
      this.misses++;
      return undefined;
    }
    if (Date.now() > e.exp) {
      this.map.delete(k);
      this.misses++;
      return undefined;
    }
    // LRU 触摸
    this.map.delete(k);
    this.map.set(k, e);
    this.hits++;
    return e.v;
  }
  set(k, v) {
    if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(k, { v, exp: Date.now() + this.ttlMs });
  }
  get stats() {
    return { size: this.map.size, hits: this.hits, misses: this.misses };
  }
}

/**
 * 从模型输出中抽取第一个 JSON 值。
 * 兼容：```json 围栏、前置说明文字、尾随注释。
 */
export function extractJson(text) {
  if (typeof text !== 'string') return undefined;
  const s = text.trim();

  // 1) 直接就是 JSON
  for (const attempt of [s]) {
    try {
      return JSON.parse(attempt);
    } catch {
      /* continue */
    }
  }

  // 2) 去围栏
  const fences = [...s.matchAll(/```(?:json|JSON)?\s*([\s\S]*?)```/g)];
  for (const f of fences) {
    const body = f[1].trim();
    try {
      return JSON.parse(body);
    } catch {
      /* continue */
    }
  }

  // 3) 扫描第一个平衡的 {...} / [...]
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    const start = s.indexOf(open);
    if (start < 0) continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') {
        inStr = true;
        continue;
      }
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          const body = s.slice(start, i + 1);
          try {
            return JSON.parse(body);
          } catch {
            break;
          }
        }
      }
    }
  }
  return undefined;
}

/**
 * 极简 JSON Schema 校验（type/properties/required/items/enum/const）。
 * 返回 { ok, errors[] }。
 */
export function validate(value, schema, pathStr = '$') {
  const errors = [];
  const walk = (v, s, p) => {
    if (!s || typeof s !== 'object') return;
    if (s.const !== undefined && v !== s.const) {
      errors.push(`${p}: 期望常量 ${JSON.stringify(s.const)}`);
      return;
    }
    if (Array.isArray(s.enum) && !s.enum.includes(v)) {
      errors.push(`${p}: 期望枚举 ${JSON.stringify(s.enum)}`);
      return;
    }
    if (s.type) {
      const types = Array.isArray(s.type) ? s.type : [s.type];
      const actual = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
      const okType = types.some((t) => t === actual || (t === 'integer' && Number.isInteger(v)));
      if (!okType) {
        errors.push(`${p}: 类型期望 ${types.join('|')}，实际 ${actual}`);
        return;
      }
    }
    if (s.type === 'object' || (s.properties && typeof v === 'object' && v !== null)) {
      for (const req of s.required || []) {
        if (!(req in v)) errors.push(`${p}.${req}: 缺少必填字段`);
      }
      for (const [k, sub] of Object.entries(s.properties || {})) {
        if (v && k in v) walk(v[k], sub, `${p}.${k}`);
      }
    }
    if (s.type === 'array' && s.items && Array.isArray(v)) {
      v.forEach((item, i) => walk(item, s.items, `${p}[${i}]`));
    }
  };
  walk(value, schema, pathStr);
  return { ok: errors.length === 0, errors };
}

export function nowMs() {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

/**
 * t0 必须是 process.hrtime.bigint() 的返回值（BigInt）。
 * 注意：Number - BigInt 会抛 TypeError，这里统一按 BigInt 相减再转 ms。
 */
export function latencySince(t0) {
  const start = typeof t0 === 'bigint' ? t0 : BigInt(Math.round(Number(t0) * 1e6));
  return Number((process.hrtime.bigint() - start) / 1_000_000n);
}
