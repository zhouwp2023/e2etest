'use strict';

const crypto = require('node:crypto');
const { AppError } = require('../domain/errors');
const { normalizeKb, normalizeDocument, normalizeChunk, normalizeMoveTask } = require('./shape');

const SCENARIOS = [
  'happy',
  'parse_failed',
  'stalled',
  'stalled_backlog',
  'empty_doc',
  'garbled',
  'over_cap_chunks',
  'huge_chunks',
  'long_chunk',
  'duplicate',
  'no_target',
  'auth_401',
  'forbidden_403',
  'rate_429',
  'move_failed',
  'move_target_parsing',
  'move_partial',
  'chunk_list_failed',
];

const SCENARIO_LABELS = {
  happy: '全流程正常',
  parse_failed: '解析失败（带错误信息）',
  stalled: '解析停滞（疑似卡死，不推进）',
  stalled_backlog: '排队积压（长时间 pending）',
  empty_doc: '解析完成但 0 个分块（R1 阻断）',
  garbled: '分块含乱码（R6 阻断）',
  over_cap_chunks: '分块数超过拉取上限（覆盖率不足）',
  huge_chunks: '分块数远超上限（覆盖率 < 50%，禁止通过）',
  long_chunk: '含超长分块（R3 警告）',
  duplicate: '重复上传返回 409',
  no_target: '无合法入库目标',
  auth_401: 'API Key 无效（401）',
  forbidden_403: '无权限（403）',
  rate_429: '限流（前 3 次 429）',
  move_failed: '移动任务失败',
  move_target_parsing: '任务完成但目标库仍在解析',
  move_partial: '移动部分失败',
  chunk_list_failed: '分块接口 5xx',
};

const TEXT_SENTENCE =
  '本段为演示数据：知识库入库前的审核流程要求先解析、再分析、最后人工确认，任何阻断项都必须先在源文档层面修复。';

function iso(ms) {
  return new Date(ms).toISOString();
}

function buildChunks(knowledgeId, spec = {}) {
  const chunks = [];
  let index = 0;
  const push = (type, content, extra = {}) => {
    index += 1;
    chunks.push({
      id: `ch_${knowledgeId}_${String(index).padStart(4, '0')}`,
      knowledgeId,
      index,
      type,
      content,
      isEnabled: extra.isEnabled !== undefined ? extra.isEnabled : true,
      indexStatus: extra.indexStatus || 'ready',
    });
  };

  const textCount = spec.text || 0;
  for (let i = 0; i < textCount; i += 1) {
    push('text', `第 ${i + 1} 段：${TEXT_SENTENCE}`);
  }
  for (let i = 0; i < (spec.summary || 0); i += 1) {
    push('summary', `摘要 ${i + 1}：本文档说明知识库入库审核流程与阻断项处理方式。`);
  }
  for (let i = 0; i < (spec.imageOcr || 0); i += 1) {
    push('image_ocr', spec.emptyOcr ? '' : `图片 OCR 文本 ${i + 1}：流程图与表格内容示例。`);
  }
  for (let i = 0; i < (spec.garbled || 0); i += 1) {
    push('text', `����Æ· ½Ó¿Ú ˳��${'\u0001\u0002\u0003'} ${'�'.repeat(6)} ${i + 1}`);
  }
  if (spec.longChunk) {
    push('text', `超长分块：${'长'.repeat(spec.longLen || 2600)}`);
  }
  return chunks;
}

function toRemoteDoc(doc) {
  return {
    id: doc.id,
    knowledge_base_id: doc.kbId,
    file_name: doc.fileName || doc.title,
    file_type: doc.fileType,
    file_size: doc.fileSize,
    parse_status: doc.parseStatus,
    error_message: doc.errorMessage || null,
    stall_state: doc.stallState || null,
    last_activity_at: doc.lastActivityAt,
    processed_at: doc.processedAt,
    pending_subtasks_count: doc.parseStatus === 'finalizing' ? 1 : 0,
    chunk_count: (doc.chunks || []).length,
    created_at: doc.createdAt,
    updated_at: doc.lastActivityAt || doc.createdAt,
    custom_metadata: { title: doc.title },
  };
}

class MockAdapter {
  constructor({ store, stageMs = 500, scenario = 'happy', logger = () => {} } = {}) {
    this.source = 'mock';
    this.store = store;
    this.stageMs = Math.max(0, Number(stageMs) || 0);
    this.defaultScenario = SCENARIOS.includes(scenario) ? scenario : 'happy';
    this.logger = logger;
    this.capabilities = { move: true, moveTargets: true, spans: true, chunksUpdate: false, preview: false, reparse: true };
    this.state = null;
    this.timer = null;
    this.seq = 0;
    this.rateHits = 0;
    this._persistTimer = null;
    this._persistChain = Promise.resolve();
  }

  async init() {
    const saved = await this.store.readJson('mock-state.json', null);
    if (saved && Array.isArray(saved.kbs) && saved.kbs.length > 0) {
      this.state = saved;
      this.seq = saved.seq || 0;
    } else {
      this.state = this.seed();
      await this.persistNow();
    }
    this.start();
    return this;
  }

  resolveScenario(explicit) {
    if (explicit && SCENARIOS.includes(explicit)) return explicit;
    return this.defaultScenario;
  }

  seed() {
    const now = Date.now();
    const kbs = [
      { id: 'kb_demo1', name: '产品知识库（隔离库）', description: '承接上传与审核的演示隔离库', type: 'document', embeddingModelId: 'emb_demo', productionKbId: 'kb_demo_prod', updatedAt: iso(now) },
      { id: 'kb_demo_prod', name: '产品知识库（正式库）', description: '业务方实际检索使用', type: 'document', embeddingModelId: 'emb_demo', productionKbId: null, updatedAt: iso(now) },
      { id: 'kb_demo2', name: '客服知识库（未配目标）', description: '演示未配置正式库时的入库拦截', type: 'document', embeddingModelId: 'emb_demo', productionKbId: null, updatedAt: iso(now) },
      { id: 'kb_demo_faq', name: 'FAQ 知识库（不支持构建）', description: 'FAQ 类型不在本后台构建范围', type: 'faq', embeddingModelId: 'emb_faq', productionKbId: null, updatedAt: iso(now) },
    ];

    const mk = (id, title, parseStatus, extra = {}) => {
      const chunks = extra.chunks || [];
      return {
        id,
        kbId: extra.kbId || 'kb_demo1',
        title,
        fileName: extra.fileName || title,
        fileType: extra.fileType || 'md',
        fileSize: extra.fileSize !== undefined ? extra.fileSize : 12000,
        parseStatus,
        errorMessage: extra.errorMessage || null,
        stallState: extra.stallState || null,
        stageIndex: extra.stageIndex !== undefined ? extra.stageIndex : parseStatus === 'completed' ? 3 : 0,
        nextStageAt: extra.nextStageAt === undefined ? null : extra.nextStageAt,
        lastActivityAt: iso(extra.lastActivityAt || now),
        processedAt: parseStatus === 'completed' ? iso(now - 60000) : null,
        chunkCount: chunks.length,
        createdAt: iso(now - 3600000),
        scenario: extra.scenario || 'happy',
        frozen: extra.frozen === true,
        chunks,
      };
    };

    const docs = [
      mk('doc_ok', '员工手册（演示）.md', 'completed', {
        chunks: buildChunks('doc_ok', { text: 20, summary: 2, imageOcr: 2 }),
      }),
      mk('doc_parse_failed', '财务制度（演示）.pdf', 'failed', {
        errorMessage: 'docreader 解析失败：文件加密，无法提取文本（stage=parse）',
        fileType: 'pdf',
        fileSize: 524288,
      }),
      mk('doc_stalled', '接口文档（演示）.md', 'processing', {
        stageIndex: 1,
        nextStageAt: null,
        stallState: 'stalled',
        frozen: true,
        lastActivityAt: now - 26 * 60 * 1000,
        scenario: 'stalled',
      }),
      mk('doc_backlog', '制度汇编（演示）.docx', 'pending', {
        stageIndex: 0,
        nextStageAt: null,
        stallState: 'queued',
        frozen: true,
        lastActivityAt: now - 14 * 60 * 1000,
        scenario: 'stalled_backlog',
      }),
      mk('doc_empty', '扫描件（演示）.pdf', 'completed', { chunks: [], fileType: 'pdf', fileSize: 81920, scenario: 'empty_doc' }),
      mk('doc_garbled', '乱码样本（演示）.txt', 'completed', {
        chunks: buildChunks('doc_garbled', { garbled: 6 }),
        fileType: 'txt',
        scenario: 'garbled',
      }),
      mk('doc_over_cap', '超长手册（演示）.md', 'completed', {
        chunks: buildChunks('doc_over_cap', { text: 300 }),
        scenario: 'over_cap_chunks',
      }),
      mk('doc_huge', '全集（演示）.md', 'completed', {
        chunks: buildChunks('doc_huge', { text: 1000 }),
        scenario: 'huge_chunks',
      }),
      mk('doc_long_chunk', '长段落（演示）.md', 'completed', {
        chunks: buildChunks('doc_long_chunk', { text: 5, longChunk: true }),
        scenario: 'long_chunk',
      }),
    ];

    return { version: 1, seq: 100, kbs, docs, tasks: [], dedupe: [], createdAt: iso(now) };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (e) {
        this.logger({ level: 'warn', msg: 'mock tick failed', reason: String(e && e.message) });
      }
    }, 100);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this._persistTimer) clearTimeout(this._persistTimer);
    this._persistTimer = null;
  }

  _schedulePersist() {
    if (this._persistTimer) return;
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this.persistNow().catch(() => {});
    }, 50);
    if (typeof this._persistTimer.unref === 'function') this._persistTimer.unref();
  }

  async persistNow() {
    this.state.seq = this.seq;
    this._persistChain = this._persistChain.then(() => this.store.writeJson('mock-state.json', this.state)).catch(() => {});
    return this._persistChain;
  }

  // ---------- 阶段引擎 ----------

  tick(nowMs = Date.now()) {
    let changed = false;
    for (const doc of this.state.docs) {
      if (!doc.nextStageAt) continue;
      if (!['pending', 'processing', 'finalizing'].includes(doc.parseStatus)) continue;
      if (nowMs >= doc.nextStageAt) {
        this.advanceDoc(doc, 1, nowMs);
        changed = true;
      }
    }
    for (const task of this.state.tasks) {
      if (!['pending', 'processing'].includes(task.status)) continue;
      if (task.nextStageAt && nowMs >= task.nextStageAt) {
        this.advanceTask(task, nowMs);
        changed = true;
      }
    }
    if (changed) this._schedulePersist();
    return changed;
  }

  advanceDoc(doc, steps, nowMs = Date.now()) {
    if (doc.frozen) return doc;
    for (let i = 0; i < steps; i += 1) {
      if (['completed', 'failed', 'cancelled'].includes(doc.parseStatus)) return doc;
      if (doc.frozen) return doc;
      doc.stageIndex = (doc.stageIndex || 0) + 1;
      if (doc.stageIndex === 1) {
        doc.parseStatus = 'processing';
        doc.lastActivityAt = iso(nowMs);
        doc.nextStageAt = nowMs + this.stageMs;
      } else if (doc.stageIndex === 2) {
        doc.parseStatus = 'finalizing';
        doc.lastActivityAt = iso(nowMs);
        doc.nextStageAt = nowMs + this.stageMs;
      } else {
        // 终态
        doc.nextStageAt = null;
        doc.lastActivityAt = iso(nowMs);
        const scenario = doc.scenario || 'happy';
        if (scenario === 'parse_failed') {
          doc.parseStatus = 'failed';
          doc.errorMessage = doc.errorMessage || 'docreader 解析失败：文本抽取异常（stage=parse）';
          doc.chunks = [];
          doc.chunkCount = 0;
        } else if (scenario === 'stalled') {
          // 卡死：停在 processing，不推进
          doc.parseStatus = 'processing';
          doc.stageIndex = 1;
          doc.nextStageAt = null;
          doc.stallState = 'stalled';
          doc.frozen = true;
        } else {
          doc.parseStatus = 'completed';
          doc.processedAt = iso(nowMs);
          doc.errorMessage = null;
          const spec = scenario === 'empty_doc'
            ? {}
            : scenario === 'garbled'
              ? { garbled: 6 }
              : scenario === 'over_cap_chunks'
                ? { text: 300 }
                : scenario === 'huge_chunks'
                  ? { text: 1000 }
                  : scenario === 'long_chunk'
                    ? { text: 5, longChunk: true }
                    : { text: 6, summary: 1, imageOcr: 1 };
          doc.chunks = buildChunks(doc.id, spec);
          doc.chunkCount = doc.chunks.length;
        }
      }
    }
    return doc;
  }

  advanceTask(task, nowMs = Date.now()) {
    if (task.status === 'pending') {
      task.status = 'processing';
      task.progress = 50;
      task.processed = 0;
      task.updatedAt = iso(nowMs);
      task.nextStageAt = nowMs + this.stageMs;
      return task;
    }
    if (task.status === 'processing') {
      const scenario = task.scenario || 'happy';
      if (scenario === 'move_failed') {
        task.status = 'failed';
        task.error = '目标库写入失败：目标知识库不可写（演示场景）';
        task.progress = 60;
        task.failed = task.total;
      } else {
        task.status = 'completed';
        task.progress = 100;
        task.processed = task.total;
        task.failed = scenario === 'move_partial' ? 1 : 0;
        for (const id of task.knowledgeIds) {
          const doc = this.state.docs.find((d) => d.id === id);
          if (!doc) continue;
          doc.kbId = task.targetKbId;
          doc.lastActivityAt = iso(nowMs);
          if (scenario === 'move_target_parsing') {
            doc.parseStatus = 'processing';
            doc.stageIndex = 1;
            doc.nextStageAt = null;
            doc.stallState = null;
            doc.frozen = true;
            doc.lastActivityAt = iso(nowMs);
          } else {
            doc.parseStatus = 'completed';
            doc.stageIndex = 3;
            doc.nextStageAt = null;
            doc.processedAt = iso(nowMs);
          }
        }
        if (task.failed > 0) {
          task.error = `部分文档移动失败：${task.failed} 篇`;
        }
      }
      task.updatedAt = iso(nowMs);
      task.nextStageAt = null;
      return task;
    }
    return task;
  }

  // ---------- 远端语义接口 ----------

  _throwScenario(scenario) {
    if (scenario === 'auth_401') {
      throw new AppError('E_AUTH_401', { detail: { source: 'mock', scenario } });
    }
    if (scenario === 'forbidden_403') {
      throw new AppError('E_FORBIDDEN_403', { detail: { source: 'mock', scenario } });
    }
    if (scenario === 'rate_429') {
      this.rateHits += 1;
      if (this.rateHits <= 3) throw new AppError('E_RATE_LIMIT_429', { detail: { source: 'mock', attempt: this.rateHits } });
    }
  }

  async probe(opts = {}) {
    const scenario = this.resolveScenario(opts.scenario);
    const started = Date.now();
    const checks = [
      { id: 'syntax', label: '地址语法', status: 'pass', advice: '演示模式：地址不参与真实建连' },
      { id: 'network', label: 'DNS/建连', status: 'pass', advice: '演示模式：不发起网络请求' },
      { id: 'tls', label: 'TLS 证书', status: 'skip' },
      { id: 'http', label: 'HTTP 可达', status: 'pass', advice: '演示模式' },
      { id: 'auth', label: 'API Key 鉴权', status: 'pass', advice: '演示模式' },
      { id: 'scope', label: '权限范围', status: 'pass', advice: `可访问 ${this.state.kbs.length} 个知识库` },
      { id: 'capability', label: '能力探测', status: 'pass', advice: 'move/move-targets 可用（演示）' },
    ];
    try {
      this._throwScenario(scenario);
    } catch (e) {
      const step = e.code === 'E_AUTH_401' ? 'auth' : e.code === 'E_FORBIDDEN_403' ? 'scope' : 'http';
      const idx = checks.findIndex((c) => c.id === step);
      checks[idx] = {
        ...checks[idx],
        status: 'fail',
        code: e.code,
        advice:
          e.code === 'E_AUTH_401'
            ? '演示场景：API Key 无效（401）——真实环境请在 WeKnora 空间设置中重新获取'
            : e.code === 'E_FORBIDDEN_403'
              ? '演示场景：无权限（403）——确认 Key 的空间范围'
              : '演示场景：请求过多（429），请稍后重试',
      };
      return { connected: false, latencyMs: Date.now() - started, kbCount: null, checks, mode: 'mock', source: 'mock' };
    }
    return {
      connected: true,
      latencyMs: Math.max(1, Date.now() - started),
      kbCount: this.state.kbs.length,
      checks,
      mode: 'mock',
      source: 'mock',
    };
  }

  async listKbs(opts = {}) {
    this._throwScenario(this.resolveScenario(opts.scenario));
    return this.state.kbs.map((kb) => {
      const docs = this.state.docs.filter((d) => d.kbId === kb.id);
      return normalizeKb({ ...kb, knowledge_count: docs.length });
    });
  }

  async createKb(input) {
    const now = Date.now();
    this.seq += 1;
    const kb = {
      id: `kb_local${this.seq}`,
      name: input.name,
      description: input.description || '',
      type: input.type || 'document',
      embeddingModelId: input.embeddingModelId || (input.type === 'faq' ? 'emb_faq' : 'emb_demo'),
      productionKbId: null,
      updatedAt: iso(now),
    };
    this.state.kbs.push(kb);
    await this.persistNow();
    return normalizeKb({ ...kb, knowledge_count: 0 });
  }

  async getKb(id) {
    const kb = this.state.kbs.find((k) => k.id === id);
    if (!kb) throw new AppError('E_NOT_FOUND_404', { detail: { kbId: id } });
    const docs = this.state.docs.filter((d) => d.kbId === kb.id);
    return normalizeKb({ ...kb, knowledge_count: docs.length });
  }

  async listDocuments(kbId, query = {}) {
    this._throwScenario(this.resolveScenario(query.scenario));
    let docs = this.state.docs.filter((d) => d.kbId === kbId);
    if (query.parseStatus) docs = docs.filter((d) => d.parseStatus === query.parseStatus);
    if (query.keyword) docs = docs.filter((d) => d.title.includes(query.keyword));
    const total = docs.length;
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(1000, Math.max(1, Number(query.pageSize) || 20));
    const slice = docs.slice((page - 1) * pageSize, page * pageSize);
    return { items: slice.map((d) => normalizeDocument(toRemoteDoc(d))), total };
  }

  async getDocument(id, opts = {}) {
    this._throwScenario(this.resolveScenario(opts.scenario));
    const doc = this.state.docs.find((d) => d.id === id);
    if (!doc) throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: id } });
    return normalizeDocument(toRemoteDoc(doc));
  }

  _newDoc(kbId, input) {
    const now = Date.now();
    this.seq += 1;
    return {
      id: `kn_${now.toString(36)}${this.seq}`,
      kbId,
      title: input.title || input.fileName || '未命名',
      fileName: input.fileName || input.title,
      fileType: input.fileType || 'txt',
      fileSize: input.fileSize || 0,
      parseStatus: 'pending',
      errorMessage: null,
      stallState: null,
      stageIndex: 0,
      nextStageAt: now + Math.max(0, this.stageMs),
      lastActivityAt: iso(now),
      processedAt: null,
      chunkCount: 0,
      createdAt: iso(now),
      scenario: input.scenario,
      sourceType: input.sourceType,
      frozen: false,
      chunks: [],
    };
  }

  async uploadFile(kbId, input = {}) {
    const scenario = this.resolveScenario(input.scenario);
    const kb = this.state.kbs.find((k) => k.id === kbId);
    if (!kb) throw new AppError('E_NOT_FOUND_404', { detail: { kbId } });
    if (kb.type !== 'document') {
      throw new AppError('E_VALIDATION', {
        message: `该知识库类型为 ${kb.type}，本后台不支持向其上传文档`,
        hint: '请选择 type=document 的知识库',
      });
    }
    if (scenario === 'duplicate') {
      throw new AppError('E_DUPLICATE_DOCUMENT', { detail: { scenario, fileName: input.fileName } });
    }
    const key = `file:${kbId}:${input.fileName}`;
    if (this.state.dedupe.includes(key)) {
      const existing = this.state.docs.find((d) => d.kbId === kbId && d.fileName === input.fileName);
      throw new AppError('E_DUPLICATE_DOCUMENT', { detail: { existingKnowledgeId: existing ? existing.id : null } });
    }
    this.state.dedupe.push(key);
    const doc = this._newDoc(kbId, { ...input, scenario, sourceType: 'file' });
    this.state.docs.push(doc);
    this.tick();
    await this.persistNow();
    return this.getDocument(doc.id);
  }

  async importUrl(kbId, input = {}) {
    const scenario = this.resolveScenario(input.scenario);
    const key = `url:${kbId}:${input.url}`;
    if (scenario === 'duplicate' || this.state.dedupe.includes(key)) {
      throw new AppError('E_DUPLICATE_DOCUMENT', { detail: { url: input.url } });
    }
    this.state.dedupe.push(key);
    const doc = this._newDoc(kbId, {
      title: input.title || input.url,
      fileName: input.url,
      fileType: 'url',
      scenario,
      sourceType: 'url',
    });
    this.state.docs.push(doc);
    this.tick();
    await this.persistNow();
    return this.getDocument(doc.id);
  }

  async createMarkdown(kbId, input = {}) {
    const scenario = this.resolveScenario(input.scenario);
    const doc = this._newDoc(kbId, {
      title: input.title || '手工 Markdown',
      fileName: input.title || 'manual.md',
      fileType: 'md',
      fileSize: Buffer.byteLength(String(input.content || ''), 'utf8'),
      scenario,
      sourceType: 'markdown',
    });
    if ((input.status || 'publish') === 'draft') {
      doc.parseStatus = 'pending';
      doc.nextStageAt = null;
      doc.stallState = 'queued';
    }
    this.state.docs.push(doc);
    this.tick();
    await this.persistNow();
    return this.getDocument(doc.id);
  }

  async listChunks(knowledgeId, query = {}) {
    const scenario = this.resolveScenario(query.scenario);
    if (scenario === 'chunk_list_failed') {
      throw new AppError('E_UPSTREAM_5XX', { detail: { scenario, endpoint: 'chunks' } });
    }
    const doc = this.state.docs.find((d) => d.id === knowledgeId);
    if (!doc) throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId } });
    if (doc.parseStatus !== 'completed') return { items: [], total: 0 };
    let chunks = doc.chunks;
    if (query.chunkType) {
      const types = String(query.chunkType).split(',').map((s) => s.trim()).filter(Boolean);
      if (types.length) chunks = chunks.filter((c) => types.includes(c.type));
    }
    const total = chunks.length;
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const slice = chunks.slice((page - 1) * pageSize, page * pageSize);
    return { items: slice.map((c) => normalizeChunk({ ...c, chunk_index: c.index })), total };
  }

  async reparse(id) {
    const doc = this.state.docs.find((d) => d.id === id);
    if (!doc) throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: id } });
    const now = Date.now();
    doc.parseStatus = 'pending';
    doc.stageIndex = 0;
    doc.errorMessage = null;
    doc.stallState = null;
    doc.chunks = [];
    doc.chunkCount = 0;
    doc.scenario = 'happy'; // 重新提交解析后走正常场景
    doc.frozen = false;
    doc.lastActivityAt = iso(now);
    doc.nextStageAt = now + Math.max(0, this.stageMs);
    this.tick();
    await this.persistNow();
    return { taskId: `reparse_${doc.id}` };
  }

  async getPreview(id) {
    const doc = this.state.docs.find((d) => d.id === id);
    if (!doc) throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: id } });
    return { contentType: 'text/plain', text: `演示预览：${doc.title}` };
  }

  async listMoveTargets(kbId, opts = {}) {
    const scenario = this.resolveScenario(opts.scenario);
    if (scenario === 'no_target') return [];
    const source = this.state.kbs.find((k) => k.id === kbId);
    if (!source) throw new AppError('E_NOT_FOUND_404', { detail: { kbId } });
    return this.state.kbs
      .filter((kb) => kb.id !== kbId && kb.type === source.type && kb.embeddingModelId === source.embeddingModelId)
      .map((kb) => normalizeKb({ ...kb, knowledge_count: this.state.docs.filter((d) => d.kbId === kb.id).length }));
  }

  async moveDocuments(input = {}) {
    const scenario = this.resolveScenario(input.scenario);
    const ids = Array.isArray(input.knowledgeIds) ? input.knowledgeIds : [];
    if (ids.length === 0 || ids.length > 20) {
      throw new AppError('E_VALIDATION', { message: '单次入库必须包含 1–20 篇文档' });
    }
    const now = Date.now();
    this.seq += 1;
    const task = {
      id: `mv_${now.toString(36)}${this.seq}`,
      status: 'pending',
      progress: 0,
      total: ids.length,
      processed: 0,
      failed: 0,
      error: null,
      sourceKbId: input.sourceKbId,
      targetKbId: input.targetKbId,
      knowledgeIds: ids,
      mode: input.mode || 'reuse_vectors',
      scenario,
      createdAt: iso(now),
      updatedAt: iso(now),
      nextStageAt: now + Math.max(0, this.stageMs),
    };
    this.state.tasks.push(task);
    this.tick();
    await this.persistNow();
    return normalizeMoveTask(task);
  }

  async getMoveProgress(taskId, opts = {}) {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) throw new AppError('E_NOT_FOUND_404', { detail: { taskId } });
    this.tick();
    return normalizeMoveTask(task);
  }

  scenarios() {
    return {
      available: SCENARIOS.map((code) => ({ code, label: SCENARIO_LABELS[code] })),
      active: [this.defaultScenario],
      source: 'mock',
    };
  }

  /** 手动推进：测试与演示的确定性入口（不依赖 sleep）。 */
  async advance(opts = {}) {
    const nowMs = Date.now();
    const steps = Number.isFinite(opts.steps) ? Math.max(1, opts.steps) : 1;
    const touched = [];
    if (opts.docId) {
      const doc = this.state.docs.find((d) => d.id === opts.docId);
      if (!doc) throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: opts.docId } });
      if (opts.stallMs) doc.lastActivityAt = iso(nowMs - opts.stallMs);
      this.advanceDoc(doc, steps, nowMs);
      touched.push(doc.id);
    } else {
      for (const doc of this.state.docs) {
        if (['pending', 'processing', 'finalizing'].includes(doc.parseStatus) && doc.nextStageAt) {
          this.advanceDoc(doc, steps, nowMs);
          touched.push(doc.id);
        }
      }
      for (const task of this.state.tasks) {
        if (!['pending', 'processing'].includes(task.status)) continue;
        for (let i = 0; i < steps; i += 1) {
          if (!['pending', 'processing'].includes(task.status)) break;
          this.advanceTask(task, nowMs);
        }
      }
    }
    // 无 nextStageAt 的文档（手工 markdown 草稿等）在显式 advance 时也应推进
    if (!opts.docId) {
      for (const doc of this.state.docs) {
        if (['pending', 'processing', 'finalizing'].includes(doc.parseStatus) && !doc.nextStageAt) {
          this.advanceDoc(doc, steps, nowMs);
          touched.push(doc.id);
        }
      }
    }
    await this.persistNow();
    return { advanced: touched, at: iso(nowMs) };
  }

  async reset() {
    await this.store.remove('mock-state.json');
    this.seq = 100;
    this.state = this.seed();
    this.rateHits = 0;
    await this.persistNow();
    return { reset: true, kbs: this.state.kbs.length, docs: this.state.docs.length };
  }

  /** 供本地台账核对目标库文档解析状态（D4 判据）。 */
  async findDocumentByTitle(kbId, title) {
    const doc = this.state.docs.find((d) => d.kbId === kbId && (d.title === title || d.fileName === title));
    if (!doc) return null;
    return this.getDocument(doc.id);
  }
}

module.exports = { MockAdapter, SCENARIOS, SCENARIO_LABELS, buildChunks };
