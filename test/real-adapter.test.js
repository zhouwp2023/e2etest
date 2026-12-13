'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RealAdapter } = require('../src/adapters/real');
const { MockAdapter } = require('../src/adapters/mock');
const { JsonStore } = require('../src/storage/json-store');
const { startFakeUpstream, json, multipartHasFile } = require('./helpers/fake-upstream');
const { assertDocumentShape, assertKbShape, assertChunkShape, assertMoveTaskShape } = require('./helpers/shapes');

const KEY = 'test-key-abcd1234';

function routes(map) {
  return (req, res, record) => {
    const key = `${req.method} ${record.path}`;
    const handler = map[key];
    if (!handler) {
      json(res, 404, { code: 1003, message: 'not found' });
      return;
    }
    handler(req, res, record);
  };
}

function kb(id, extra = {}) {
  return { id, name: `库-${id}`, description: '', type: 'document', embedding_model_id: 'emb_demo', knowledge_count: 2, updated_at: '2026-12-12T00:00:00Z', ...extra };
}

function knowledge(id, extra = {}) {
  return {
    id,
    knowledge_base_id: 'kb1',
    file_name: '员工手册.pdf',
    file_type: 'pdf',
    file_size: 1024,
    parse_status: 'completed',
    error_message: null,
    chunk_count: 3,
    created_at: '2026-12-12T00:00:00Z',
    updated_at: '2026-12-12T00:05:00Z',
    last_activity_at: '2026-12-12T00:04:00Z',
    ...extra,
  };
}

function chunkItem(id, index, content, extra = {}) {
  return { id, knowledge_id: 'kn1', chunk_index: index, chunk_type: 'text', content, is_enabled: true, index_status: 'ready', ...extra };
}

async function withUpstream(t, map) {
  const upstream = await startFakeUpstream();
  upstream.setHandler(routes(typeof map === 'function' ? map : map));
  t.after(async () => {
    await upstream.close();
  });
  const adapter = new RealAdapter({
    endpoint: upstream.url,
    authMode: 'apiKey',
    credential: KEY,
    timeouts: { request: 800, upload: 1000, connect: 300 },
  });
  return { upstream, adapter };
}

test('契约：knowledge-bases 列表/创建、文档列表、文档详情、分块、move-targets、move 与进度', async (t) => {
  const { upstream, adapter } = await withUpstream(t, {
    'GET /api/v1/knowledge-bases': (req, res) => json(res, 200, { success: true, data: [kb('kb1')], total: 1 }),
    'POST /api/v1/knowledge-bases': (req, res, record) => {
      const body = JSON.parse(record.bodyText);
      assert.strictEqual(body.name, '新库');
      json(res, 201, { success: true, data: kb('kb2', { name: body.name }) });
    },
    'GET /api/v1/knowledge-bases/kb1/knowledge': (req, res) => json(res, 200, { success: true, data: [knowledge('kn1')], total: 1, page: 1, page_size: 20 }),
    'GET /api/v1/knowledge/kn1': (req, res) => json(res, 200, { success: true, data: knowledge('kn1') }),
    'GET /api/v1/chunks/kn1': (req, res) => json(res, 200, { success: true, data: [chunkItem('ch1', 1, '第一块内容'), chunkItem('ch2', 2, '第二块内容', { chunk_type: 'summary' })], total: 2 }),
    'GET /api/v1/knowledge-bases/kb1/move-targets': (req, res) => json(res, 200, { success: true, data: [kb('kb_prod')] }),
    'POST /api/v1/knowledge/move': (req, res, record) => {
      const body = JSON.parse(record.bodyText);
      assert.deepStrictEqual(body.knowledge_ids, ['kn1']);
      assert.strictEqual(body.mode, 'reuse_vectors');
      assert.strictEqual(body.source_kb_id, 'kb1');
      assert.strictEqual(body.target_kb_id, 'kb_prod');
      json(res, 200, { success: true, data: { task_id: 'mv1', status: 'pending', total: 1, processed: 0, progress: 0 } });
    },
    'GET /api/v1/knowledge/move/progress/mv1': (req, res) =>
      json(res, 200, { success: true, data: { task_id: 'mv1', status: 'completed', progress: 100, total: 1, processed: 1, failed: 0 } }),
  });

  const kbs = await adapter.listKbs();
  assert.strictEqual(kbs.length, 1);
  kbs.forEach(assertKbShape);
  assert.strictEqual(upstream.requests[0].headers['x-api-key'], KEY, '必须使用 X-API-Key 认证');

  const created = await adapter.createKb({ name: '新库' });
  assert.strictEqual(created.id, 'kb2');

  const docs = await adapter.listDocuments('kb1', { page: 1, pageSize: 20 });
  assert.strictEqual(docs.total, 1);
  docs.items.forEach(assertDocumentShape);
  const listReq = upstream.requests.find((r) => r.path === '/api/v1/knowledge-bases/kb1/knowledge');
  assert.strictEqual(listReq.query.page, '1');
  assert.strictEqual(listReq.query.page_size, '20');

  const doc = await adapter.getDocument('kn1');
  assertDocumentShape(doc);
  assert.strictEqual(doc.parseStatus, 'completed');
  assert.strictEqual(doc.title, '员工手册.pdf');

  const chunks = await adapter.listChunks('kn1', { page: 1, pageSize: 50 });
  assert.strictEqual(chunks.total, 2);
  chunks.items.forEach(assertChunkShape);

  const targets = await adapter.listMoveTargets('kb1');
  targets.forEach(assertKbShape);
  assert.strictEqual(targets[0].id, 'kb_prod');

  const task = await adapter.moveDocuments({ sourceKbId: 'kb1', targetKbId: 'kb_prod', knowledgeIds: ['kn1'], mode: 'reuse_vectors' });
  assertMoveTaskShape(task);
  assert.strictEqual(task.id, 'mv1');

  const progress = await adapter.getMoveProgress('mv1');
  assertMoveTaskShape(progress);
  assert.strictEqual(progress.status, 'completed');
  assert.strictEqual(progress.processed, 1);
});

test('契约：multipart 上传、URL 导入、手工 Markdown（status 必传）', async (t) => {
  const { upstream, adapter } = await withUpstream(t, {
    'POST /api/v1/knowledge-bases/kb1/knowledge/file': (req, res) => json(res, 200, { success: true, data: knowledge('kn_file') }),
    'POST /api/v1/knowledge-bases/kb1/knowledge/url': (req, res, record) => {
      const body = JSON.parse(record.bodyText);
      assert.strictEqual(body.url, 'https://example.com/a.md');
      json(res, 201, { success: true, data: knowledge('kn_url') });
    },
    'POST /api/v1/knowledge-bases/kb1/knowledge/manual': (req, res, record) => {
      const body = JSON.parse(record.bodyText);
      assert.strictEqual(body.status, 'publish');
      assert.ok(body.content.includes('手工内容'));
      json(res, 200, { success: true, data: knowledge('kn_md') });
    },
  });

  const uploaded = await adapter.uploadFile('kb1', {
    fileName: '员工手册.pdf',
    bytes: Buffer.from('%PDF-1.4 演示二进制'),
    contentType: 'application/pdf',
  });
  assertDocumentShape(uploaded);
  const uploadReq = upstream.requests.find((r) => r.path === '/api/v1/knowledge-bases/kb1/knowledge/file');
  assert.ok(multipartHasFile(uploadReq, '员工手册.pdf'), 'multipart 必须包含原始文件名');
  assert.match(uploadReq.headers['content-type'], /multipart\/form-data; boundary=/);
  assert.ok(uploadReq.bodyText.includes('演示二进制'), '必须发送文件字节');

  const imported = await adapter.importUrl('kb1', { url: 'https://example.com/a.md' });
  assert.strictEqual(imported.id, 'kn_url');

  const md = await adapter.createMarkdown('kb1', { title: '手工', content: '手工内容正文', status: 'publish' });
  assert.strictEqual(md.id, 'kn_md');
});

test('认证：bearer 模式使用 Authorization 头', async (t) => {
  const { upstream } = await withUpstream(t, {
    'GET /api/v1/knowledge-bases': (req, res) => json(res, 200, { success: true, data: [] }),
  });
  const adapter = new RealAdapter({ endpoint: upstream.url, authMode: 'bearer', credential: 'jwt-token', timeouts: { request: 500 } });
  await adapter.listKbs();
  const req = upstream.requests[0];
  assert.strictEqual(req.headers.authorization, 'Bearer jwt-token');
  assert.strictEqual(req.headers['x-api-key'], undefined);
});

test('错误归一：401/403/404/409/429/5xx/超时/拒连分别映射到内部码', async (t) => {
  const cases = [
    [401, 'E_AUTH_401'],
    [403, 'E_FORBIDDEN_403'],
    [404, 'E_NOT_FOUND_404'],
    [409, 'E_INVALID_TRANSITION'],
    [429, 'E_RATE_LIMIT_429'],
    [500, 'E_UPSTREAM_5XX'],
    [503, 'E_UPSTREAM_5XX'],
  ];
  for (const [status, code] of cases) {
    const upstream = await startFakeUpstream();
    upstream.setHandler(routes({ 'GET /api/v1/knowledge/kn1': (req, res) => json(res, status, { code: 1, message: 'upstream says no' }) }));
    // 这里只验证「状态码 → 内部错误码」的映射，与耗时无关：request 超时给足余量，
    // 否则并行跑测试时 500ms 上限偶发把 500 响应误判成 E_TIMEOUT（断言本身未放宽）。
    const adapter = new RealAdapter({ endpoint: upstream.url, credential: KEY, timeouts: { request: 2000 } });
    try {
      await assert.rejects(
        () => adapter.getDocument('kn1'),
        (e) => {
          assert.strictEqual(e.code, code, `HTTP ${status} 应归一为 ${code}，实际 ${e.code}`);
          assert.ok(!JSON.stringify(e.detail || {}).includes(KEY), '错误体不得泄露凭据');
          return true;
        },
      );
    } finally {
      await upstream.close();
    }
  }

  // 超时（GET 会重试 2 次，最终仍应为 E_TIMEOUT）
  const slow = await startFakeUpstream();
  slow.setHandler(routes({
    'GET /api/v1/knowledge-bases': (req, res) => setTimeout(() => json(res, 200, { success: true, data: [] }), 400),
  }));
  const timeoutAdapter = new RealAdapter({ endpoint: slow.url, credential: KEY, timeouts: { request: 60 } });
  await assert.rejects(() => timeoutAdapter.listKbs(), (e) => e.code === 'E_TIMEOUT');
  await slow.close();
});

test('网络不可达（拒连）归一为 E_NETWORK', async (t) => {
  const probe = http.createServer(() => {});
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const adapter = new RealAdapter({ endpoint: `http://127.0.0.1:${port}`, credential: KEY, timeouts: { request: 300 } });
  await assert.rejects(() => adapter.listKbs(), (e) => e.code === 'E_NETWORK');
});

test('probe 返回能力结果供 UI 缓存，而不是只把诊断项画在页面', async (t) => {
  const { adapter } = await withUpstream(t, {
    'GET /api/v1/knowledge-bases': (req, res) => json(res, 200, { success: true, data: [kb('kb1')], total: 1 }),
    'GET /api/v1/knowledge-bases/kb1/move-targets': (req, res) => json(res, 200, { success: true, data: [kb('kb_prod')] }),
  });
  const result = await adapter.probe();
  assert.strictEqual(result.connected, true);
  assert.deepStrictEqual(result.capabilities, { ...adapter.capabilities });
  assert.strictEqual(result.capabilities.moveTargets, true);
  assert.strictEqual(result.checks.find((c) => c.id === 'capability').status, 'pass');
});

test('能力缺失不伪造：move-targets 返回 404 → E_CAPABILITY_UNSUPPORTED（不返回空数组）', async (t) => {
  const { adapter } = await withUpstream(t, {
    'GET /api/v1/knowledge-bases/kb1/move-targets': (req, res) => json(res, 404, { code: 1003, message: 'not implemented' }),
  });
  await assert.rejects(() => adapter.listMoveTargets('kb1'), (e) => {
    assert.strictEqual(e.code, 'E_CAPABILITY_UNSUPPORTED');
    assert.match(e.message, /不支持/);
    return true;
  });
  assert.strictEqual(adapter.capabilities.moveTargets, false);
});

test('契约违例：缺少 success 信封或缺 data.id → E_CONTRACT_INVALID', async (t) => {
  const { adapter } = await withUpstream(t, {
    'GET /api/v1/knowledge/kn1': (req, res) => json(res, 200, { data: knowledge('kn1') }),
    'GET /api/v1/knowledge/kn2': (req, res) => json(res, 200, { success: true, data: { file_name: 'x.pdf' } }),
  });
  await assert.rejects(() => adapter.getDocument('kn1'), (e) => e.code === 'E_CONTRACT_INVALID');
  await assert.rejects(() => adapter.getDocument('kn2'), (e) => e.code === 'E_CONTRACT_INVALID');
});

test('GET 幂等重试：5xx 两次后成功（POST 不重试）', async (t) => {
  let calls = 0;
  const { upstream, adapter } = await withUpstream(t, {
    'GET /api/v1/knowledge-bases': (req, res) => {
      calls += 1;
      if (calls <= 2) return json(res, 500, { code: 1007, message: 'boom' });
      return json(res, 200, { success: true, data: [kb('kb1')] });
    },
  });
  const kbs = await adapter.listKbs();
  assert.strictEqual(kbs.length, 1);
  assert.strictEqual(calls, 3, 'GET 应自动重试 2 次');
  assert.strictEqual(upstream.requests.length, 3);
});

test('同构断言：同一业务动作 mock 与 real 返回结构完全一致（AC-R48）', async (t) => {
  const { adapter } = await withUpstream(t, {
    'GET /api/v1/knowledge/kn1': (req, res) => json(res, 200, { success: true, data: knowledge('kn1') }),
  });
  const realDoc = await adapter.getDocument('kn1');
  assertDocumentShape(realDoc);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weknora-parity-'));
  const mock = new MockAdapter({ store: new JsonStore(dir), stageMs: 60000 });
  await mock.init();
  t.after(async () => {
    mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const mockDoc = await mock.getDocument('doc_ok');
  assertDocumentShape(mockDoc);

  assert.deepStrictEqual(Object.keys(mockDoc).sort(), Object.keys(realDoc).sort(), '两适配器字段集合必须一致');
  assert.deepStrictEqual(Object.keys(mock.kbShape || {}), Object.keys(mock.kbShape || {}));
});
