'use strict';

const crypto = require('node:crypto');
const { AppError } = require('./errors');

/** 审计记录中的敏感字段名（大小写不敏感） */
const SECRET_KEY_RE = /(pass(word)?|key|token|secret|authorization|credential)/i;

function sanitize(value, depth = 0) {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k)) continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  return value;
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * append-only 审计：JSONL 追加写；两阶段（intent/result）保证“无痕不动作”。
 * 写入失败 → AppError E_AUDIT_UNAVAILABLE（调用方必须放弃业务动作）。
 */
class AuditLog {
  constructor({ store, source = 'mock', failMode = false, now = () => new Date() }) {
    this.store = store;
    this.source = source;
    this.failMode = failMode;
    this.now = now;
  }

  async append(event) {
    if (this.failMode) {
      throw new AppError('E_AUDIT_UNAVAILABLE', { detail: { reason: 'audit_write_disabled' } });
    }
    const entry = {
      id: event.id || newId('aud'),
      requestId: event.requestId || newId('req'),
      phase: event.phase || 'result',
      at: event.at || this.now().toISOString(),
      actor: event.actor || '系统',
      role: event.role || 'system',
      action: event.action,
      targetType: event.targetType || 'document',
      targetId: event.targetId || null,
      note: event.note || '',
      result: event.result || 'success',
      source: event.source || this.source,
      detail: sanitize(event.detail || {}),
    };
    try {
      await this.store.appendJsonl('audit.jsonl', entry);
    } catch (e) {
      throw new AppError('E_AUDIT_UNAVAILABLE', { detail: { reason: e.code || 'write_failed' } });
    }
    return entry;
  }

  /** 系统动作：单条 result 记录（actor=系统 / role=system）。 */
  async record(input) {
    return this.append({ ...input, phase: 'result', result: input.result || 'success', actor: input.actor || '系统', role: input.role || 'system' });
  }

  /** 两阶段包裹：先 intent，再执行；失败补写 result=failed/denied。返回 fn 的 value（若有）。 */
  async withAction(meta, fn) {
    const requestId = newId('req');
    await this.append({ ...meta, requestId, phase: 'intent', result: 'pending', detail: meta.detail || {} });
    try {
      const out = await fn();
      const detail = (out && typeof out === 'object' && out.detail) || {};
      const targetId = (out && typeof out === 'object' && out.targetId) || meta.targetId || null;
      await this.append({
        ...meta,
        targetId,
        requestId,
        phase: 'result',
        result: 'success',
        note: meta.note,
        detail: { ...(meta.detail || {}), ...detail },
      });
      return out && typeof out === 'object' && 'value' in out ? out.value : out;
    } catch (e) {
      await this.append({
        ...meta,
        requestId,
        phase: 'result',
        result: e && e.denied ? 'denied' : 'failed',
        note: meta.note,
        detail: { ...(meta.detail || {}), code: e && e.code, message: e && e.message },
      });
      throw e;
    }
  }

  async all() {
    return this.store.readJsonl('audit.jsonl');
  }

  /**
   * 查询：默认 view=latest 按 requestId 折叠为一条。
   * 排序：时间倒序（同时间按 id 倒序）。
   */
  async query({ docId, actor, action, from, to, view = 'latest', page = 1, pageSize = 50 } = {}) {
    const rows = await this.all();
    let filtered = rows;
    if (docId) filtered = filtered.filter((r) => r.targetId === docId);
    if (actor) filtered = filtered.filter((r) => r.actor === actor);
    if (action) filtered = filtered.filter((r) => r.action === action);
    if (from) {
      const fromMs = Date.parse(from);
      if (Number.isFinite(fromMs)) filtered = filtered.filter((r) => Date.parse(r.at) >= fromMs);
    }
    if (to) {
      const toMs = Date.parse(to);
      if (Number.isFinite(toMs)) filtered = filtered.filter((r) => Date.parse(r.at) <= toMs);
    }

    let items;
    if (view === 'raw') {
      items = [...filtered];
    } else {
      const byRequest = new Map();
      for (const row of filtered) {
        const key = row.requestId || row.id;
        const existing = byRequest.get(key);
        if (!existing) {
          byRequest.set(key, row);
          continue;
        }
        // 优先保留 result 行
        if (existing.phase !== 'result' && row.phase === 'result') byRequest.set(key, row);
        else if (existing.phase === row.phase && Date.parse(row.at) > Date.parse(existing.at)) byRequest.set(key, row);
      }
      items = [...byRequest.values()];
    }

    items.sort((a, b) => {
      const diff = Date.parse(b.at) - Date.parse(a.at);
      if (diff !== 0) return diff;
      return String(b.id).localeCompare(String(a.id));
    });

    const total = items.length;
    const size = Math.max(1, Math.min(500, pageSize));
    const current = Math.max(1, page);
    const start = (current - 1) * size;
    return {
      items: items.slice(start, start + size),
      total,
      page: current,
      pageSize: size,
    };
  }
}

module.exports = { AuditLog, sanitize, newId, SECRET_KEY_RE };
