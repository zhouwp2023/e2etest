'use strict';

const http = require('node:http');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { JsonStore } = require('./storage/json-store');
const { ConfigRepo, DocumentsRepo, KbsRepo, AnalysisRepo, ROLES, normalizeEndpoint } = require('./storage/repos');
const { AppError } = require('./domain/errors');
const { AuditLog } = require('./domain/audit');
const { DocumentService } = require('./domain/documents');
const { KbService } = require('./domain/kbs');
const { createAdapter } = require('./adapters');
const { RealAdapter } = require('./adapters/real');
const { Router } = require('./http/router');
const { ok, fail, sendText, sendJson } = require('./http/respond');
const { readJsonBody, readMultipart } = require('./http/multipart');

const REPO_ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const VERSION = '0.1.0';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function makeLogger(env) {
  const level = env.LOG_LEVEL || 'info';
  const levels = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
  const threshold = levels[level] !== undefined ? levels[level] : 20;
  return (entry) => {
    const lvl = entry.level || 'info';
    if ((levels[lvl] || 20) < threshold) return;
    try {
      process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
    } catch {
      /* 日志失败不影响请求 */
    }
  };
}

async function createApp({ env = process.env } = {}) {
  const dataDir = env.WEKNORA_DATA_DIR ? path.resolve(env.WEKNORA_DATA_DIR) : path.join(REPO_ROOT, '.data');
  const log = makeLogger(env);

  const store = new JsonStore(dataDir);
  const configRepo = new ConfigRepo(store, env);
  await configRepo.load();

  const docsRepo = new DocumentsRepo(store);
  await docsRepo.load();
  const kbsRepo = new KbsRepo(store);
  await kbsRepo.load();
  const analysisRepo = new AnalysisRepo(store);
  await analysisRepo.load();

  const runtime = { adapter: null };

  const scenarioEnv = env.MOCK_SCENARIO || 'happy';
  runtime.adapter = await createAdapter({
    mode: configRepo.get().mode,
    endpoint: configRepo.get().endpoint,
    authMode: configRepo.get().authMode,
    credential: configRepo.get().credential,
    tenantId: configRepo.get().tenantId,
    store,
    stageMs: env.MOCK_STAGE_MS !== undefined ? Number(env.MOCK_STAGE_MS) : 500,
    scenario: scenarioEnv,
    logger: log,
    timeouts: {
      request: env.UPSTREAM_TIMEOUT_MS ? Number(env.UPSTREAM_TIMEOUT_MS) : 15000,
      upload: env.UPSTREAM_UPLOAD_TIMEOUT_MS ? Number(env.UPSTREAM_UPLOAD_TIMEOUT_MS) : 120000,
      connect: 5000,
    },
  });

  const audit = new AuditLog({
    store,
    source: runtime.adapter.source,
    failMode: env.WEKNORA_TEST_AUDIT_FAIL === '1',
  });

  const kbService = new KbService({
    configRepo,
    kbsRepo,
    docsRepo,
    adapter: runtime.adapter,
    audit,
  });

  const documents = new DocumentService({
    configRepo,
    docsRepo,
    analysisRepo,
    kbsRepo,
    kbService,
    adapter: runtime.adapter,
    audit,
  });

  // U-2：适配器声明 mirrorDocs 时（默认 mock）把远端文档镜像成本地台账，保证卡片数与列表同源
  async function mirrorRemoteDocs(options) {
    try {
      return await documents.syncMirrorDocs(options);
    } catch (e) {
      log({ level: 'warn', msg: '镜像远端文档失败（不影响启动）', reason: String((e && e.message) || e) });
      return { skipped: true, reason: (e && e.code) || 'E_INTERNAL', created: 0, removed: 0 };
    }
  }

  await mirrorRemoteDocs();

  async function rebuildAdapter() {
    const cfg = configRepo.get();
    if (runtime.adapter && typeof runtime.adapter.close === 'function') runtime.adapter.close();
    runtime.adapter = await createAdapter({
      mode: cfg.mode,
      endpoint: cfg.endpoint,
      authMode: cfg.authMode,
      credential: cfg.credential,
      tenantId: cfg.tenantId,
      store,
      stageMs: env.MOCK_STAGE_MS !== undefined ? Number(env.MOCK_STAGE_MS) : 500,
      scenario: scenarioEnv,
      logger: log,
      timeouts: {
        request: env.UPSTREAM_TIMEOUT_MS ? Number(env.UPSTREAM_TIMEOUT_MS) : 15000,
        upload: env.UPSTREAM_UPLOAD_TIMEOUT_MS ? Number(env.UPSTREAM_UPLOAD_TIMEOUT_MS) : 120000,
        connect: 5000,
      },
    });
    documents.adapter = runtime.adapter;
    kbService.adapter = runtime.adapter;
    audit.source = runtime.adapter.source;
    await mirrorRemoteDocs();
  }

  async function identify(req) {
    // 请求头只允许 ByteString，前端用 encodeURIComponent 编码中文姓名，这里解码
    const rawName = String(req.headers['x-operator-name'] || '').trim();
    let name = rawName;
    if (rawName) {
      try {
        name = decodeURIComponent(rawName);
      } catch {
        name = rawName;
      }
    }
    const role = String(req.headers['x-operator-role'] || '').trim();
    if (!name || name.length > 40 || !ROLES.includes(role)) {
      await audit.record({
        actor: name || '未提供身份',
        role: role || 'unknown',
        action: 'role.denied',
        targetType: 'identity',
        targetId: null,
        result: 'denied',
        note: '缺少或非法的身份请求头',
        detail: { hasName: Boolean(name), role: role || null, path: req.url },
      });
      throw new AppError('E_IDENTITY_REQUIRED', {
        detail: { nameLength: name.length, role: role || null, allowedRoles: ROLES },
      });
    }
    return { name, role };
  }

  async function requireRole(actor, roles, action, targetId = null) {
    if (roles.includes(actor.role)) return;
    await audit.record({
      actor: actor.name,
      role: actor.role,
      action: 'role.denied',
      targetType: 'document',
      targetId,
      result: 'denied',
      note: `尝试执行 ${action}（需要 ${roles.join('/')}）`,
      detail: { required: roles.join('|'), actual: actor.role, operation: action },
    });
    throw new AppError('E_ROLE_FORBIDDEN', {
      detail: { required: roles.join('|'), actual: actor.role, operation: action },
    });
  }

  function scenarioOf(ctx, body) {
    const header = ctx.req.headers['x-mock-scenario'];
    if (header) return String(header);
    if (body && body.scenario) return String(body.scenario);
    return undefined;
  }

  function ensureConfigured() {
    if (!configRepo.configured()) throw new AppError('E_NOT_CONFIGURED');
  }

  // ---------------- 路由 ----------------

  const router = new Router();

  router.get('/api/health', async ({ res }) => {
    ok(res, {
      status: 'ok',
      mode: configRepo.get().mode,
      source: runtime.adapter.source,
      version: VERSION,
      uptimeMs: Math.round(process.uptime() * 1000),
      configured: configRepo.configured(),
    });
  });

  router.get('/api/config', async ({ res }) => {
    const view = configRepo.view();
    // 运行中的适配器见过真实响应后才知道能力；合并实时值，避免刚成功入库、
    // 连接页却仍显示“未探测”。probe/持久化值仍保留作为下次启动的基线。
    view.capabilities = { ...view.capabilities, ...((runtime.adapter && runtime.adapter.capabilities) || {}) };
    ok(res, view);
  });

  router.put('/api/config', async (ctx) => {
    const { actor, req, res } = ctx;
    const body = await readJsonBody(req);
    const sensitiveKeys = ['endpoint', 'authMode', 'credential', 'tenantId', 'mode', 'limits', 'capabilities'];
    const touchesSensitive = sensitiveKeys.some((k) => body[k] !== undefined);
    if (touchesSensitive) await requireRole(actor, ['admin'], 'config.change');

    const patch = {};
    if (body.operator !== undefined) {
      const name = String((body.operator && body.operator.name) || '').trim();
      const role = String((body.operator && body.operator.role) || '').trim();
      if (!name || name.length > 40) {
        throw new AppError('E_VALIDATION', { message: '操作人姓名必填且不超过 40 个字符', detail: { field: 'operator.name' } });
      }
      if (!ROLES.includes(role)) {
        throw new AppError('E_VALIDATION', { message: '角色必须是 operator / reviewer / admin', detail: { field: 'operator.role' } });
      }
      patch.operator = { name, role };
    }

    if (body.endpoint !== undefined) {
      if (String(body.endpoint).trim() === '') {
        patch.endpoint = '';
      } else {
        const normalized = normalizeEndpoint(body.endpoint);
        if (!normalized.ok) {
          throw new AppError('E_VALIDATION', {
            message: normalized.reason,
            hint: '请填写形如 http://host:8080 的地址（含协议，不含 /api/v1）',
            detail: { field: 'endpoint' },
          });
        }
        patch.endpoint = normalized.endpoint;
      }
    }
    if (body.authMode !== undefined) {
      if (!['apiKey', 'bearer'].includes(body.authMode)) {
        throw new AppError('E_VALIDATION', { message: '认证方式必须是 apiKey 或 bearer', detail: { field: 'authMode' } });
      }
      patch.authMode = body.authMode;
    }
    if (body.credential !== undefined) {
      if (typeof body.credential !== 'string' || body.credential.length > 4096) {
        throw new AppError('E_VALIDATION', { message: '凭据格式不合法', detail: { field: 'credential' } });
      }
      patch.credential = body.credential;
    }
    if (body.tenantId !== undefined) patch.tenantId = String(body.tenantId).trim();
    if (body.mode !== undefined) {
      if (!['mock', 'real'].includes(body.mode)) {
        throw new AppError('E_VALIDATION', { message: '模式必须是 mock 或 real', detail: { field: 'mode' } });
      }
      patch.mode = body.mode;
    }
    if (body.limits !== undefined) {
      const limits = {};
      for (const key of ['fetchCapChunks', 'riskCapCoverage', 'approveCoverageMin', 'stallAfterMs', 'maxUploadBytes', 'reviewLockMs']) {
        if (body.limits[key] === undefined) continue;
        const n = Number(body.limits[key]);
        if (!Number.isFinite(n) || n <= 0) {
          throw new AppError('E_VALIDATION', { message: `limits.${key} 必须是正数`, detail: { field: `limits.${key}` } });
        }
        limits[key] = n;
      }
      patch.limits = limits;
    }

    const previousMode = configRepo.get().mode;
    const action = body.mode !== undefined && body.mode !== previousMode ? 'mode.change' : 'config.change';
    const connectionChanged = ['endpoint', 'authMode', 'credential', 'tenantId', 'mode'].some((k) => patch[k] !== undefined);

    const result = await audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action,
        targetType: 'config',
        targetId: null,
        note: action === 'mode.change' ? `模式切换：${previousMode} → ${patch.mode}` : '更新连接配置',
        detail: {
          fields: Object.keys(patch),
          mode: patch.mode,
          endpoint: patch.endpoint,
          credentialProvided: patch.credential !== undefined,
        },
      },
      async () => {
        await configRepo.save(patch);
        if (connectionChanged) await rebuildAdapter();
        return { value: configRepo.view(), detail: { mode: configRepo.get().mode } };
      },
    );
    ok(res, result);
  });

  async function runDiagnostics({ mode, endpoint, authMode, credential, tenantId, scenario }) {
    const checksTemplate = () => [
      { id: 'syntax', label: '地址语法', status: 'skip' },
      { id: 'network', label: 'DNS/建连', status: 'skip' },
      { id: 'tls', label: 'TLS 证书', status: 'skip' },
      { id: 'http', label: 'HTTP 可达', status: 'skip' },
      { id: 'auth', label: 'API Key 鉴权', status: 'skip' },
      { id: 'scope', label: '权限范围', status: 'skip' },
      { id: 'capability', label: '能力探测', status: 'skip' },
    ];

    if (mode === 'mock') {
      const result = await runtime.adapter.probe({ scenario });
      return { ...result, mode: 'mock', source: 'mock' };
    }

    const checks = checksTemplate();
    if (!String(endpoint || '').trim()) {
      checks[0] = { ...checks[0], status: 'fail', advice: '请填写实例地址，例如 http://192.168.1.10:8080', code: 'E_NOT_CONFIGURED' };
      return { connected: false, latencyMs: 0, kbCount: null, mode: 'real', source: 'real', checks };
    }
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized.ok) {
      // 地址语法失败：立即返回，不发起任何上游请求（AC-R04）
      checks[0] = { ...checks[0], status: 'fail', advice: normalized.reason, code: 'E_VALIDATION' };
      return { connected: false, latencyMs: 0, kbCount: null, mode: 'real', source: 'real', checks };
    }
    checks[0] = {
      ...checks[0],
      status: 'pass',
      advice: normalized.strippedApiPrefix ? `已自动去除 /api/v1，使用 ${normalized.endpoint}` : '地址格式正确',
    };
    if (!credential) {
      checks[4] = { ...checks[4], status: 'fail', advice: '请填写 API Key（WeKnora 空间设置中获取）', code: 'E_IDENTITY_REQUIRED' };
      return { connected: false, latencyMs: 0, kbCount: null, mode: 'real', source: 'real', checks };
    }
    const probeAdapter = new RealAdapter({
      endpoint: normalized.endpoint,
      authMode,
      credential,
      tenantId,
      timeouts: { request: 15000, upload: 120000, connect: 5000 },
      logger: () => {},
    });
    const result = await probeAdapter.probe();
    return { ...result, mode: 'real', source: 'real', checks: result.checks || checks };
  }

  router.post('/api/config/test', async (ctx) => {
    const { actor, req, res } = ctx;
    await requireRole(actor, ['admin'], 'config.test');
    const body = await readJsonBody(req).catch(() => ({}));
    const cfg = configRepo.get();
    const mode = body.mode || cfg.mode;
    const endpoint = body.endpoint !== undefined ? body.endpoint : cfg.endpoint;
    const authMode = body.authMode || cfg.authMode;
    const credential = body.credential !== undefined ? body.credential : cfg.credential;
    const tenantId = body.tenantId !== undefined ? body.tenantId : cfg.tenantId;
    const scenario = scenarioOf(ctx, body);

    const result = await runDiagnostics({ mode, endpoint, authMode, credential, tenantId, scenario });

    configRepo.setProbe({
      at: new Date().toISOString(),
      connected: Boolean(result.connected),
      kbCount: result.kbCount === undefined ? null : result.kbCount,
      latencyMs: result.latencyMs || 0,
      mode,
    });
    if (result.mode === cfg.mode) {
      try {
        // 探测使用的是临时 probeAdapter；它的能力结果必须回写到运行时适配器，
        // 否则页面刚显示“move-targets 可用”，能力状态却仍是“未探测”。
        if (result.capabilities) runtime.adapter.capabilities = { ...runtime.adapter.capabilities, ...result.capabilities };
        await configRepo.save({ capabilities: runtime.adapter.capabilities || cfg.capabilities });
      } catch {
        /* 能力缓存写入失败不影响诊断结果 */
      }
    }
    ok(res, result);
  });

  router.get('/api/knowledge-bases', async ({ res }) => {
    ensureConfigured();
    const items = await kbService.list();
    ok(res, { items, total: items.length, source: runtime.adapter.source });
  });

  router.post('/api/knowledge-bases', async (ctx) => {
    const { actor, req, res } = ctx;
    await requireRole(actor, ['admin'], 'kb.create');
    ensureConfigured();
    const body = await readJsonBody(req);
    const kb = await kbService.create(body, actor);
    ok(res, kb, 201);
  });

  router.put('/api/knowledge-bases/:id', async (ctx) => {
    const { actor, req, res, params } = ctx;
    await requireRole(actor, ['admin'], 'kb.update_target', null);
    ensureConfigured();
    const body = await readJsonBody(req);
    const kb = await kbService.update(params.id, body, actor);
    ok(res, kb);
  });

  router.get('/api/knowledge-bases/:id/move-targets', async ({ res, params }) => {
    ensureConfigured();
    const items = await kbService.moveTargets(params.id);
    ok(res, { items, total: items.length });
  });

  router.get('/api/knowledge-bases/:id/documents', async ({ res, params, url }) => {
    ensureConfigured();
    const q = url.searchParams;
    const result = documents.list({
      kbId: params.id,
      state: q.get('state') || undefined,
      parseStatus: q.get('parseStatus') || undefined,
      sourceType: q.get('source') || undefined,
      q: q.get('q') || undefined,
      page: Number(q.get('page') || 1),
      pageSize: Number(q.get('pageSize') || 20),
    });
    ok(res, result);
  });

  router.post('/api/knowledge-bases/:id/documents/file', async (ctx) => {
    const { actor, req, res, params } = ctx;
    ensureConfigured();
    const cfg = configRepo.get();
    const { fields, file } = await readMultipart(req, { maxUploadBytes: cfg.limits.maxUploadBytes });
    const scenario = scenarioOf(ctx, fields);
    const data = await documents.uploadFile(
      {
        kbId: params.id,
        fileName: file.fileName,
        bytes: file.bytes,
        contentType: file.contentType,
        scenario,
      },
      actor,
    );
    ok(res, data);
  });

  router.post('/api/knowledge-bases/:id/documents/url', async (ctx) => {
    const { actor, req, res, params } = ctx;
    ensureConfigured();
    const body = await readJsonBody(req);
    const data = await documents.importUrl(
      { kbId: params.id, url: body.url, title: body.title, scenario: scenarioOf(ctx, body) },
      actor,
    );
    ok(res, data);
  });

  router.post('/api/knowledge-bases/:id/documents/markdown', async (ctx) => {
    const { actor, req, res, params } = ctx;
    ensureConfigured();
    const body = await readJsonBody(req);
    const data = await documents.createMarkdown(
      {
        kbId: params.id,
        title: body.title,
        content: body.content,
        status: body.status,
        scenario: scenarioOf(ctx, body),
      },
      actor,
    );
    ok(res, data);
  });

  router.get('/api/documents', async ({ res, url }) => {
    const q = url.searchParams;
    ok(
      res,
      documents.list({
        kbId: q.get('kbId') || undefined,
        state: q.get('state') || undefined,
        parseStatus: q.get('parseStatus') || undefined,
        q: q.get('q') || undefined,
        page: Number(q.get('page') || 1),
        pageSize: Number(q.get('pageSize') || 20),
      }),
    );
  });

  router.get('/api/documents/:id', async ({ res, params, actor }) => {
    ok(res, await documents.view(params.id, actor));
  });

  router.post('/api/documents/:id/refresh', async ({ res, params, actor }) => {
    ok(res, await documents.refresh(params.id, actor));
  });

  // M-2：列表页轮询用（2 段路径，与 /api/documents/:id/refresh 的 3 段不冲突）
  router.post('/api/documents/refresh', async (ctx) => {
    const body = await readJsonBody(ctx.req).catch(() => ({}));
    // { refreshed:[docId], failed:[{docId,code}], count } —— count 只数成功项（N-5）
    ok(ctx.res, await documents.refreshInflight({ kbId: body.kbId || undefined, actor: ctx.actor }));
  });

  router.get('/api/documents/:id/chunks', async ({ res, params, url }) => {
    ok(
      res,
      await documents.chunks(params.id, {
        page: Number(url.searchParams.get('page') || 1),
        pageSize: Number(url.searchParams.get('pageSize') || 20),
        chunkType: url.searchParams.get('chunkType') || undefined,
      }),
    );
  });

  router.get('/api/documents/:id/analysis', async ({ res, params }) => {
    ok(res, await documents.analysisOf(params.id));
  });

  router.post('/api/documents/:id/analyze', async (ctx) => {
    ok(ctx.res, await documents.analyze(ctx.params.id, ctx.actor, { scenario: scenarioOf(ctx) }));
  });

  router.post('/api/documents/:id/review', async (ctx) => {
    const { actor, req, res, params } = ctx;
    const body = await readJsonBody(req);
    // M-1（D-R2）：resubmit 的角色守卫在领域层（文档存在 + 状态 + 覆盖率），与迁移表一致；
    // approve/return/reject 仍仅 reviewer/admin
    if (body.decision !== 'resubmit') await requireRole(actor, ['reviewer', 'admin'], 'review', params.id);
    ok(res, await documents.review(params.id, { decision: body.decision, note: body.note }, actor));
  });

  router.post('/api/documents/:id/claim-review', async (ctx) => {
    const { actor, res, params } = ctx;
    await requireRole(actor, ['reviewer', 'admin'], 'review.claim', params.id);
    ok(res, await documents.claimReview(params.id, actor));
  });

  router.post('/api/documents/:id/release-review', async (ctx) => {
    const { actor, req, res, params } = ctx;
    await requireRole(actor, ['reviewer', 'admin'], 'review.release', params.id);
    const body = await readJsonBody(req).catch(() => ({}));
    if (body.force) await requireRole(actor, ['admin'], 'review.release.force', params.id);
    ok(res, await documents.releaseReview(params.id, actor, { force: Boolean(body.force) }));
  });

  router.post('/api/documents/:id/retry', async (ctx) => {
    const { actor, req, res, params } = ctx;
    const body = await readJsonBody(req).catch(() => ({}));
    if (body.target !== undefined && body.target !== 'parse') {
      throw new AppError('E_VALIDATION', { message: '本轮仅支持 target=parse（重新解析）', detail: { target: body.target } });
    }
    ok(res, await documents.retryParse(params.id, actor));
  });

  router.get('/api/documents/:id/ingest', async ({ res, params, actor }) => {
    ok(res, await documents.ingestView(params.id, actor));
  });

  router.post('/api/documents/:id/ingest', async (ctx) => {
    const { actor, req, res, params } = ctx;
    await requireRole(actor, ['admin'], 'ingest', params.id);
    const body = await readJsonBody(req).catch(() => ({}));
    ok(res, await documents.submitIngest(params.id, actor, { scenario: scenarioOf(ctx, body) }));
  });

  router.get('/api/audit', async ({ res, url, actor }) => {
    const q = url.searchParams;
    const scope = actor.role === 'admin' ? 'all' : 'self';
    const result = await audit.query({
      docId: q.get('docId') || undefined,
      actor: scope === 'self' ? actor.name : q.get('actor') || undefined,
      action: q.get('action') || undefined,
      from: q.get('from') || undefined,
      to: q.get('to') || undefined,
      view: q.get('view') || 'latest',
      page: Number(q.get('page') || 1),
      pageSize: Number(q.get('pageSize') || 50),
    });
    ok(res, {
      ...result,
      scope,
      scopeNote: scope === 'self' ? '仅显示你参与的记录（Admin 可查看全量）' : null,
    });
  });

  router.get('/api/mock/scenarios', async ({ res }) => {
    if (runtime.adapter.source !== 'mock') throw new AppError('E_MOCK_ONLY');
    ok(res, runtime.adapter.scenarios());
  });

  router.post('/api/mock/advance', async (ctx) => {
    if (runtime.adapter.source !== 'mock') throw new AppError('E_MOCK_ONLY');
    const body = await readJsonBody(ctx.req).catch(() => ({}));
    if (body.docId) {
      // 允许使用本地文档 id（UI/E2E 更自然），内部转换为远端 knowledgeId
      const local = docsRepo.get(body.docId);
      if (local) body.docId = local.knowledgeId;
    }
    ok(ctx.res, await runtime.adapter.advance(body));
  });

  router.post('/api/mock/reset', async (ctx) => {
    await requireRole(ctx.actor, ['admin'], 'mock.reset');
    if (runtime.adapter.source !== 'mock') throw new AppError('E_MOCK_ONLY');
    const result = await runtime.adapter.reset();
    // 重置后重新播种本地台账（prune 只清理镜像来的、远端已不存在的记录）
    const mirror = await mirrorRemoteDocs({ prune: true });
    ok(ctx.res, { ...result, mirror });
  });

  // ---------------- 静态资源 ----------------

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new AppError('E_METHOD_NOT_ALLOWED', { detail: { method: req.method, path: pathname } });
    }
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (rel.includes('..') || rel.includes('\0')) {
      throw new AppError('E_NOT_FOUND', { message: '资源不存在' });
    }
    const abs = path.join(PUBLIC_DIR, rel);
    if (!abs.startsWith(PUBLIC_DIR)) {
      throw new AppError('E_NOT_FOUND', { message: '资源不存在' });
    }
    try {
      const data = await fsp.readFile(abs);
      const type = CONTENT_TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      if (pathname === '/' || pathname.endsWith('.html')) {
        sendText(
          res,
          404,
          '<!doctype html><meta charset="utf-8"><title>页面不存在</title><h1>页面不存在</h1><p>请返回 <a href="/">首页</a>。</p>',
          CONTENT_TYPES['.html'],
        );
        return;
      }
      throw new AppError('E_NOT_FOUND', { message: '资源不存在', detail: { path: pathname } });
    }
  }

  // ---------------- 请求分发 ----------------

  async function handle(req, res) {
    const started = Date.now();
    const rawUrl = req.url || '/';
    let pathname = rawUrl.split('?')[0];
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      /* 保底：使用原始路径 */
    }
    try {
      if (!pathname.startsWith('/api/')) {
        await serveStatic(req, res, pathname);
        return;
      }
      const match = router.find(req.method, pathname);
      if (!match.handler) {
        if (match.methodNotAllowed) {
          throw new AppError('E_METHOD_NOT_ALLOWED', {
            message: `${pathname} 不支持 ${req.method} 方法`,
            detail: { path: pathname, method: req.method },
          });
        }
        throw new AppError('E_NOT_FOUND', { message: `接口不存在：${pathname}`, detail: { path: pathname } });
      }
      let actor = null;
      if (pathname !== '/api/health') {
        actor = await identify(req);
      }
      const url = new URL(rawUrl, 'http://127.0.0.1');
      await match.handler({ req, res, url, params: match.params, actor });
      log({
        level: 'info',
        method: req.method,
        path: pathname,
        status: res.statusCode,
        ms: Date.now() - started,
      });
    } catch (e) {
      try {
        fail(res, e);
      } catch {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: 'E_INTERNAL', message: '服务内部错误' } });
      }
      log({
        level: 'warn',
        method: req.method,
        path: pathname,
        status: res.statusCode,
        ms: Date.now() - started,
        code: e && e.code,
        reason: e && e.message,
      });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log({ level: 'error', msg: 'unhandled request error', reason: String(e && e.message) });
      if (!res.headersSent) {
        try {
          fail(res, e);
        } catch {
          /* noop */
        }
      }
    });
  });

  const app = {
    server,
    store,
    configRepo,
    audit,
    documents,
    kbService,
    docsRepo,
    runtime,
    dataDir,
    async listen(port = 3000) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      return server.address().port;
    },
    async close() {
      if (runtime.adapter && typeof runtime.adapter.close === 'function') runtime.adapter.close();
      await new Promise((resolve) => server.close(() => resolve()));
      await store.flush();
    },
  };

  return app;
}

async function main() {
  const env = process.env;
  let app;
  try {
    app = await createApp({ env });
  } catch (e) {
    process.stderr.write(`启动失败：${(e && e.message) || e}\n`);
    process.exitCode = 1;
    return;
  }
  const port = env.PORT !== undefined ? Number(env.PORT) : 3000;
  try {
    const actual = await app.listen(Number.isFinite(port) ? port : 3000);
    const mode = app.configRepo.get().mode;
    process.stdout.write(`WeKnora 知识库构建管理后台已启动：http://127.0.0.1:${actual}  mode=${mode}\n`);
    if (mode === 'mock') {
      process.stdout.write('当前为演示模式（mock）：数据为内置示例，不会写入任何真实实例；顶栏常驻“演示数据”徽标。\n');
    } else if (!app.configRepo.configured()) {
      process.stdout.write('当前为真实模式但尚未配置连接：请打开页面填写实例地址与 API Key。\n');
    }
  } catch (e) {
    process.stderr.write(`监听端口失败：${(e && e.message) || e}\n`);
    process.exitCode = 1;
    return;
  }

  const shutdown = async (signal) => {
    process.stdout.write(`收到 ${signal}，正在关闭…\n`);
    try {
      await app.close();
      process.exitCode = 0;
    } catch {
      process.exitCode = 1;
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  main();
}

module.exports = { createApp, VERSION };
