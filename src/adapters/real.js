'use strict';

const { AppError } = require('../domain/errors');
const {
  normalizeKb,
  normalizeDocument,
  normalizeChunk,
  normalizeMoveTask,
  assertDocumentContract,
} = require('./shape');

function buildBaseUrl(endpoint) {
  const raw = String(endpoint || '').trim().replace(/\s+/g, '');
  if (!raw) {
    throw new AppError('E_NOT_CONFIGURED', { message: '尚未配置 WeKnora 实例地址' });
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError('E_VALIDATION', {
      message: 'WeKnora 实例地址格式不合法',
      hint: '请填写形如 http://host:8080 的地址（含协议，不含 /api/v1）',
    });
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.toLowerCase().endsWith('/api/v1')) pathname = pathname.slice(0, -'/api/v1'.length);
  return `${url.protocol}//${url.host}${pathname}/api/v1`;
}

function classifyNetworkError(err) {
  const name = err && err.name;
  const code = (err && (err.code || (err.cause && err.cause.code))) || '';
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return new AppError('E_TIMEOUT', { detail: { reason: code || 'timeout' } });
  }
  if (String(code).startsWith('ERR_TLS') || String(code).startsWith('CERT_') || String(code).startsWith('UNABLE_TO_')) {
    return new AppError('E_NETWORK', {
      message: 'WeKnora 实例证书不受信任',
      hint: '如为自签名证书，请在连接页高级选项中显式允许不安全连接',
      detail: { reason: code },
    });
  }
  return new AppError('E_NETWORK', { detail: { reason: code || name || 'network_error' } });
}

class RealAdapter {
  constructor({ endpoint, authMode = 'apiKey', credential = '', tenantId = '', timeouts = {}, logger = () => {} }) {
    this.source = 'real';
    this.endpoint = endpoint;
    this.authMode = authMode;
    this.credential = credential;
    this.tenantId = tenantId;
    this.baseUrl = buildBaseUrl(endpoint);
    this.timeouts = {
      request: timeouts.request || 15000,
      upload: timeouts.upload || 120000,
      connect: timeouts.connect || 5000,
    };
    this.logger = logger;
    this.capabilities = { move: null, moveTargets: null, spans: null, chunksUpdate: null, preview: null, reparse: null };
    // 真实模式下远端文档不自动导入本地台账（D1/D4：不得伪造入库范围）
    this.mirrorDocs = false;

  }

  authHeaders() {
    const headers = {};
    if (this.authMode === 'bearer') headers.Authorization = `Bearer ${this.credential}`;
    else headers['X-API-Key'] = this.credential;
    if (this.tenantId) headers['X-Tenant-ID'] = this.tenantId;
    return headers;
  }

  urlFor(pathname, query) {
    const u = new URL(this.baseUrl + pathname);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === '') continue;
        u.searchParams.set(k, String(v));
      }
    }
    return u.toString();
  }

  /** 统一请求：信封解析 + 错误归一 + 仅 GET 重试。 */
  async request(method, pathname, options = {}) {
    const {
      query,
      body,
      formData,
      timeoutMs = this.timeouts.request,
      capabilityKey = null,
      conflictCode = 'E_INVALID_TRANSITION',
      retries = method === 'GET' ? 2 : 0,
    } = options;

    const url = this.urlFor(pathname, query);
    const headers = { Accept: 'application/json', ...this.authHeaders() };
    let payload;
    if (formData) {
      payload = formData;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const started = Date.now();
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        const res = await fetch(url, {
          method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await res.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        this.logger({
          method,
          path: pathname,
          status: res.status,
          ms: Date.now() - started,
          attempt,
        });

        if (res.ok) {
          if (capabilityKey) this.capabilities[capabilityKey] = true;
          if (!json || typeof json !== 'object') {
            throw new AppError('E_CONTRACT_INVALID', { detail: { status: res.status, reason: 'empty_body' } });
          }
          if (json.success === false) {
            throw this.classify(res.status || 200, json, { capabilityKey, conflictCode });
          }
          return this.unwrap(json, res.status);
        }

        // 5xx 与网络类可重试（仅 GET）
        if (method === 'GET' && res.status >= 500 && attempt <= retries) {
          await new Promise((r) => setTimeout(r, attempt === 1 ? 100 : 300));
          continue;
        }
        const err = this.classify(res.status, json, { capabilityKey, conflictCode });
        if (capabilityKey && (res.status === 404 || res.status === 405)) {
          this.capabilities[capabilityKey] = false;
        }
        throw err;
      } catch (e) {
        if (e instanceof AppError) {
          // 能力端点的 404/405 已归类为 CAPABILITY
          throw e;
        }
        const netErr = classifyNetworkError(e);
        if (method === 'GET' && attempt <= retries && netErr.code !== 'E_AUTH_401') {
          await new Promise((r) => setTimeout(r, attempt === 1 ? 100 : 300));
          continue;
        }
        throw netErr;
      }
    }
  }

  unwrap(json, status) {
    if (json && json.success === true) {
      return {
        data: json.data,
        total: json.total !== undefined ? json.total : (Array.isArray(json.data) ? json.data.length : undefined),
        page: json.page,
        pageSize: json.page_size,
      };
    }
    // 兼容 data.items 形态
    if (json && json.data && Array.isArray(json.data.items)) {
      return { data: json.data.items, total: json.data.total, page: json.data.page, pageSize: json.data.page_size };
    }
    if (json && Object.prototype.hasOwnProperty.call(json, 'success')) {
      throw new AppError('E_CONTRACT_INVALID', { detail: { status, reason: 'success_flag_invalid' } });
    }
    // 未声明 success 的成功响应：保守视为契约违例
    throw new AppError('E_CONTRACT_INVALID', { detail: { status, reason: 'missing_success_flag' } });
  }

  classify(status, body, { capabilityKey, conflictCode }) {
    const code = body && typeof body === 'object' ? body.code : undefined;
    const message = body && typeof body === 'object' ? body.message : undefined;
    const detail = { status, upstreamCode: code, capability: capabilityKey || undefined };
    if (status === 401) return new AppError('E_AUTH_401', { detail });
    if (status === 403) return new AppError('E_FORBIDDEN_403', { detail });
    if (status === 404) {
      if (capabilityKey) {
        return new AppError('E_CAPABILITY_UNSUPPORTED', { detail: { ...detail, capability: capabilityKey } });
      }
      return new AppError('E_NOT_FOUND_404', { detail });
    }
    if (status === 405) return new AppError('E_CAPABILITY_UNSUPPORTED', { detail });
    if (status === 409) return new AppError(conflictCode, { detail });
    if (status === 429) return new AppError('E_RATE_LIMIT_429', { detail });
    if (status >= 500) {
      const hint =
        code === 2200 || code === 2201
          ? '实例向量库不可用，请先修复 WeKnora 侧'
          : undefined;
      return new AppError('E_UPSTREAM_5XX', { detail, hint });
    }
    if (status === 400) return new AppError('E_VALIDATION', { detail, message: message || undefined });
    return new AppError('E_CONTRACT_INVALID', { detail });
  }

  async probe() {
    const started = Date.now();
    const checks = [
      { id: 'syntax', label: '地址语法', status: 'pass', advice: `已规范化：${this.baseUrl}` },
      { id: 'network', label: 'DNS/建连', status: 'skip' },
      { id: 'tls', label: 'TLS 证书', status: 'skip' },
      { id: 'http', label: 'HTTP 可达', status: 'skip' },
      { id: 'auth', label: 'API Key 鉴权', status: 'skip' },
      { id: 'scope', label: '权限范围', status: 'skip' },
      { id: 'capability', label: '能力探测', status: 'skip' },
    ];
    const finish = (connected, extra = {}) => ({
      connected,
      latencyMs: Date.now() - started,
      kbCount: null,
      checks,
      mode: 'real',
      ...extra,
    });

    // 第 2 步：建连（只读知识库列表）
    let kbs;
    try {
      kbs = await this.listKbs({ timeoutMs: this.timeouts.connect });
    } catch (e) {
      const code = e && e.code;
      const step = code === 'E_AUTH_401' ? 'auth' : code === 'E_FORBIDDEN_403' ? 'scope' : code === 'E_TIMEOUT' ? 'network' : code === 'E_NETWORK' ? (String(e.detail && e.detail.reason).match(/TLS|CERT/) ? 'tls' : 'network') : 'http';
      const advice =
        code === 'E_AUTH_401'
          ? 'API Key 无效或已失效：请在 WeKnora 空间设置中重新获取后粘贴'
          : code === 'E_FORBIDDEN_403'
            ? '该 Key 无权访问该空间：确认 Key 的空间范围'
            : code === 'E_TIMEOUT'
              ? '实例无响应：确认服务已启动（默认 8080 端口）'
              : code === 'E_NETWORK'
                ? '检查地址与网络；内网实例需本机可达'
                : '实例返回异常响应：请确认地址指向 WeKnora 后端（默认 8080）';
      const idx = checks.findIndex((c) => c.id === step);
      if (idx >= 0) checks[idx] = { ...checks[idx], status: 'fail', advice, code };
      if (step === 'network' || step === 'tls') checks[2] = { ...checks[2], status: 'fail', advice, code };
      return finish(false, { failureCode: code, checks });
    }

    checks[1] = { ...checks[1], status: 'pass', advice: '网络可达' };
    checks[2] = { ...checks[2], status: 'pass', advice: 'TLS 校验通过（或为 http）' };
    checks[3] = { ...checks[3], status: 'pass', advice: 'HTTP 200' };
    checks[4] = { ...checks[4], status: 'pass', advice: 'API Key 被接受' };
    checks[5] = { ...checks[5], status: 'pass', advice: `可访问 ${kbs.length} 个知识库` };

    // 第 7 步：能力探测（尽力而为，不影响连接结论）
    if (kbs.length > 0) {
      try {
        await this.listMoveTargets(kbs[0].id);
        checks[6] = { ...checks[6], status: 'pass', advice: 'move-targets 可用，支持确认入库' };
      } catch (e) {
        checks[6] = {
          ...checks[6],
          status: e.code === 'E_CAPABILITY_UNSUPPORTED' ? 'fail' : 'skip',
          advice:
            e.code === 'E_CAPABILITY_UNSUPPORTED'
              ? '该实例不支持 move-targets：确认入库将不可用（不会伪造成功）'
              : '能力探测未完成（不影响连接结论）',
          code: e.code,
        };
      }
    } else {
      checks[6] = { ...checks[6], status: 'skip', advice: '空间内暂无知识库，跳过能力探测' };
    }

    return finish(true, { kbCount: kbs.length, checks, capabilities: { ...this.capabilities } });
  }

  async listKbs(opts = {}) {
    const res = await this.request('GET', '/knowledge-bases', { timeoutMs: opts.timeoutMs });
    const list = Array.isArray(res.data) ? res.data : [];
    return list.map(normalizeKb).filter((kb) => kb.id);
  }

  async createKb(input) {
    const body = { name: input.name, description: input.description || '', type: input.type || 'document' };
    if (input.embeddingModelId) body.embedding_model_id = input.embeddingModelId;
    const res = await this.request('POST', '/knowledge-bases', { body });
    const kb = normalizeKb(res.data || {});
    if (!kb.id) throw new AppError('E_CONTRACT_INVALID', { detail: { reason: 'kb_missing_id' } });
    return kb;
  }

  async getKb(id) {
    const res = await this.request('GET', `/knowledge-bases/${encodeURIComponent(id)}`);
    return normalizeKb(res.data || {});
  }

  async listDocuments(kbId, query = {}) {
    const res = await this.request('GET', `/knowledge-bases/${encodeURIComponent(kbId)}/knowledge`, {
      query: {
        page: query.page || 1,
        page_size: Math.min(query.pageSize || 20, 1000),
        parse_status: query.parseStatus,
        keyword: query.keyword,
      },
    });
    const list = Array.isArray(res.data) ? res.data : [];
    return { items: list.map(normalizeDocument), total: res.total || list.length };
  }

  async getDocument(id) {
    const res = await this.request('GET', `/knowledge/${encodeURIComponent(id)}`);
    return assertDocumentContract(normalizeDocument(res.data || {}));
  }

  async uploadFile(kbId, input) {
    const form = new FormData();
    const bytes = input.bytes || new Uint8Array(0);
    const blob = new Blob([bytes], { type: input.contentType || 'application/octet-stream' });
    form.append('file', blob, input.fileName || 'upload.bin');
    if (input.fileName) form.append('fileName', input.fileName);
    const res = await this.request('POST', `/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/file`, {
      formData: form,
      timeoutMs: this.timeouts.upload,
      conflictCode: 'E_DUPLICATE_DOCUMENT',
    });
    return assertDocumentContract(normalizeDocument(res.data || {}));
  }

  async importUrl(kbId, input) {
    const body = { url: input.url };
    if (input.title) body.title = input.title;
    const res = await this.request('POST', `/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/url`, {
      body,
      conflictCode: 'E_DUPLICATE_DOCUMENT',
    });
    return assertDocumentContract(normalizeDocument(res.data || {}));
  }

  async createMarkdown(kbId, input) {
    const body = { content: input.content, status: input.status || 'publish' };
    if (input.title) body.title = input.title;
    const res = await this.request('POST', `/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/manual`, { body });
    return assertDocumentContract(normalizeDocument(res.data || {}));
  }

  async listChunks(knowledgeId, query = {}) {
    const res = await this.request('GET', `/chunks/${encodeURIComponent(knowledgeId)}`, {
      query: {
        page: query.page || 1,
        page_size: Math.min(query.pageSize || 20, 100),
        chunk_type: query.chunkType,
      },
    });
    const list = Array.isArray(res.data) ? res.data : [];
    return { items: list.map(normalizeChunk), total: res.total || list.length };
  }

  async reparse(id) {
    const res = await this.request('POST', `/knowledge/${encodeURIComponent(id)}/reparse`, {
      body: {},
      capabilityKey: 'reparse',
    });
    return res.data || {};
  }

  async getPreview(id) {
    const res = await this.request('GET', `/knowledge/${encodeURIComponent(id)}/preview`, {
      capabilityKey: 'preview',
    });
    return res.data;
  }

  async listMoveTargets(kbId) {
    const res = await this.request('GET', `/knowledge-bases/${encodeURIComponent(kbId)}/move-targets`, {
      capabilityKey: 'moveTargets',
    });
    const list = Array.isArray(res.data) ? res.data : [];
    return list.map(normalizeKb).filter((kb) => kb.id);
  }

  async moveDocuments(input) {
    const body = {
      source_kb_id: input.sourceKbId,
      target_kb_id: input.targetKbId,
      knowledge_ids: input.knowledgeIds,
      mode: input.mode || 'reuse_vectors',
    };
    const res = await this.request('POST', '/knowledge/move', { body, capabilityKey: 'move' });
    const task = normalizeMoveTask({ ...(res.data || {}), status: (res.data && res.data.status) || 'pending' });
    if (!task.id) throw new AppError('E_CONTRACT_INVALID', { detail: { reason: 'move_missing_task_id' } });
    return task;
  }

  async getMoveProgress(taskId) {
    const res = await this.request('GET', `/knowledge/move/progress/${encodeURIComponent(taskId)}`, {
      capabilityKey: 'move',
    });
    const task = normalizeMoveTask(res.data || {});
    if (!task.id) task.id = taskId;
    return task;
  }

  async spans(id) {
    const res = await this.request('GET', `/knowledge/${encodeURIComponent(id)}/spans`, { capabilityKey: 'spans' });
    return res.data;
  }

  async scenarios() {
    throw new AppError('E_MOCK_ONLY');
  }

  async advance() {
    throw new AppError('E_MOCK_ONLY');
  }

  async reset() {
    throw new AppError('E_MOCK_ONLY');
  }
}

module.exports = { RealAdapter, buildBaseUrl, classifyNetworkError };
