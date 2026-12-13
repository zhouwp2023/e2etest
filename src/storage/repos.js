'use strict';

const { AppError } = require('../domain/errors');

const ROLES = ['operator', 'reviewer', 'admin'];

const DEFAULT_LIMITS = {
  fetchCapChunks: 200,
  riskCapCoverage: 80,
  approveCoverageMin: 50,
  stallAfterMs: 600000,
  maxUploadBytes: 20971520,
  reviewLockMs: 1800000,
  retention: { documentsDays: 180, auditDays: 365 },
};

const DEFAULT_CONFIG = {
  schemaVersion: 1,
  endpoint: '',
  authMode: 'apiKey',
  credential: '',
  tenantId: '',
  mode: 'mock',
  operator: { name: '演示用户', role: 'admin' },
  limits: { ...DEFAULT_LIMITS },
  capabilities: { move: null, moveTargets: null, spans: null, chunksUpdate: null, preview: null, reparse: null },
  lastProbe: null,
};

function envInt(env, key, fallback) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeEndpoint(raw) {
  const value = String(raw || '').trim();
  if (!value) return { ok: false, reason: '请填写 WeKnora 实例地址，例如 http://192.168.1.10:8080' };
  if (/\s/.test(value)) return { ok: false, reason: '地址中不能包含空格' };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: '请填写形如 http://host:8080 的地址（含 http/https 协议）' };
  }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: '地址必须以 http:// 或 https:// 开头' };
  if (!url.hostname) return { ok: false, reason: '地址缺少主机名' };
  let pathname = url.pathname.replace(/\/+$/, '');
  let hinted = false;
  if (pathname.toLowerCase().endsWith('/api/v1')) {
    pathname = pathname.slice(0, -'/api/v1'.length);
    hinted = true;
  }
  const normalized = `${url.protocol}//${url.host}${pathname}`;
  return { ok: true, endpoint: normalized, strippedApiPrefix: hinted };
}

function maskCredential(credential) {
  const value = String(credential || '');
  if (!value) return '';
  const tail = value.slice(-4);
  return `••••${tail}`;
}

class ConfigRepo {
  constructor(store, env = process.env) {
    this.store = store;
    this.env = env;
    this.current = null;
    this.credentialSource = 'none';
  }

  async load() {
    const raw = await this.store.readJson('config.json', null);
    const base = { ...DEFAULT_CONFIG, ...(raw || {}) };
    base.limits = { ...DEFAULT_LIMITS, ...((raw && raw.limits) || {}) };
    base.capabilities = { ...DEFAULT_CONFIG.capabilities, ...((raw && raw.capabilities) || {}) };
    base.operator = { ...DEFAULT_CONFIG.operator, ...((raw && raw.operator) || {}) };
    if (raw && raw.schemaVersion && raw.schemaVersion !== 1) {
      throw new AppError('E_INTERNAL', {
        message: `数据目录结构版本 ${raw.schemaVersion} 与当前版本不兼容`,
        hint: '请备份后清空数据目录（默认 .data/）再启动',
        http: 500,
      });
    }

    // env 优先于文件
    if (this.env.WEKNORA_ENDPOINT) base.endpoint = this.env.WEKNORA_ENDPOINT;
    if (this.env.WEKNORA_AUTH_MODE) base.authMode = this.env.WEKNORA_AUTH_MODE;
    if (this.env.WEKNORA_TENANT_ID) base.tenantId = this.env.WEKNORA_TENANT_ID;
    if (this.env.WEKNORA_MODE) base.mode = this.env.WEKNORA_MODE;
    if (this.env.WEKNORA_API_KEY) {
      base.credential = this.env.WEKNORA_API_KEY;
      this.credentialSource = 'env';
    } else {
      this.credentialSource = base.credential ? 'file' : 'none';
    }

    base.limits.fetchCapChunks = envInt(this.env, 'FETCH_CAP_CHUNKS', base.limits.fetchCapChunks);
    base.limits.riskCapCoverage = envInt(this.env, 'RISK_CAP_COVERAGE', base.limits.riskCapCoverage);
    base.limits.approveCoverageMin = envInt(this.env, 'APPROVE_COVERAGE_MIN', base.limits.approveCoverageMin);
    base.limits.stallAfterMs = envInt(this.env, 'STALL_AFTER_MS', base.limits.stallAfterMs);
    base.limits.maxUploadBytes = envInt(this.env, 'MAX_UPLOAD_BYTES', base.limits.maxUploadBytes);
  base.limits.reviewLockMs = envInt(this.env, 'REVIEW_LOCK_MS', base.limits.reviewLockMs);

    if (!['mock', 'real'].includes(base.mode)) base.mode = 'mock';
    if (!['apiKey', 'bearer'].includes(base.authMode)) base.authMode = 'apiKey';
    if (!ROLES.includes(base.operator.role)) base.operator.role = 'operator';
    this.current = base;
    return base;
  }

  get() {
    if (!this.current) throw new AppError('E_INTERNAL', { message: '配置尚未加载' });
    return this.current;
  }

  configured() {
    const cfg = this.get();
    if (cfg.mode === 'mock') return true;
    return Boolean(cfg.endpoint && cfg.credential);
  }

  view() {
    const cfg = this.get();
    return {
      endpoint: cfg.endpoint,
      authMode: cfg.authMode,
      tenantId: cfg.tenantId,
      credentialMasked: maskCredential(cfg.credential),
      credentialSource: this.env.WEKNORA_API_KEY ? 'env' : cfg.credential ? 'file' : 'none',
      mode: cfg.mode,
      operator: { ...cfg.operator },
      limits: { ...cfg.limits },
      capabilities: { ...cfg.capabilities },
      lastProbe: cfg.lastProbe,
      configured: this.configured(),
      schemaVersion: cfg.schemaVersion,
    };
  }

  /** 写入配置：只落盘非 env 覆盖的字段（env 覆盖的字段以 env 为准，但仍记录到文件以便审计可读）。 */
  async save(patch) {
    const cfg = this.get();
    const next = {
      ...cfg,
      ...patch,
      limits: { ...cfg.limits, ...(patch.limits || {}) },
      capabilities: { ...cfg.capabilities, ...(patch.capabilities || {}) },
      operator: patch.operator ? { ...cfg.operator, ...patch.operator } : cfg.operator,
    };
    next.schemaVersion = 1;
    this.current = next;
    const { ...persisted } = next;
    await this.store.writeJson('config.json', persisted);
    return next;
  }

  setProbe(result) {
    this.current.lastProbe = result;
  }
}

class DocumentsRepo {
  constructor(store) {
    this.store = store;
    this.items = [];
    this.loaded = false;
  }

  async load() {
    const raw = await this.store.readJson('documents.json', []);
    this.items = Array.isArray(raw) ? raw : [];
    this.loaded = true;
    return this.items;
  }

  all() {
    return this.items;
  }

  get(id) {
    return this.items.find((d) => d.id === id) || null;
  }

  findByKnowledgeId(knowledgeId) {
    return this.items.find((d) => d.knowledgeId === knowledgeId) || null;
  }

  async save(doc) {
    const idx = this.items.findIndex((d) => d.id === doc.id);
    if (idx === -1) this.items.push(doc);
    else this.items[idx] = doc;
    await this.store.writeJson('documents.json', this.items);
    return doc;
  }

  countByKb(kbId) {
    return this.items.filter((d) => d.kbId === kbId).length;
  }

  async remove(id) {
    const idx = this.items.findIndex((d) => d.id === id);
    if (idx === -1) return false;
    this.items.splice(idx, 1);
    await this.store.writeJson('documents.json', this.items);
    return true;
  }

  awaitingByKb(kbId) {
    return this.items.filter((d) => d.kbId === kbId && d.state === 'awaiting_review').length;
  }
}

class KbsRepo {
  constructor(store) {
    this.store = store;
    this.map = {};
  }

  async load() {
    const raw = await this.store.readJson('kbs.json', {});
    this.map = raw && typeof raw === 'object' ? raw : {};
    return this.map;
  }

  get(kbId) {
    return this.map[kbId] || null;
  }

  async save(kbId, patch) {
    this.map[kbId] = {
      ...(this.map[kbId] || { kbId }),
      ...patch,
      kbId,
      updatedAt: new Date().toISOString(),
    };
    await this.store.writeJson('kbs.json', this.map);
    return this.map[kbId];
  }
}

class AnalysisRepo {
  constructor(store) {
    this.store = store;
    this.map = {};
  }

  async load() {
    const raw = await this.store.readJson('analysis.json', {});
    this.map = raw && typeof raw === 'object' ? raw : {};
    return this.map;
  }

  get(knowledgeId) {
    return this.map[knowledgeId] || null;
  }

  async save(snapshot) {
    this.map[snapshot.knowledgeId] = snapshot;
    await this.store.writeJson('analysis.json', this.map);
    return snapshot;
  }
}

module.exports = {
  ROLES,
  DEFAULT_CONFIG,
  DEFAULT_LIMITS,
  ConfigRepo,
  DocumentsRepo,
  KbsRepo,
  AnalysisRepo,
  normalizeEndpoint,
  maskCredential,
};
