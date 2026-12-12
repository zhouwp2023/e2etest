'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { startServer, fileForm, ADMIN, REVIEWER, OPERATOR } = require('./helpers/server');

async function setupFlow(s, overrides = {}) {
  const stagingRes = await s.api('POST', '/api/knowledge-bases', {
    body: { name: overrides.stagingName || '集成测试隔离库', description: 'e2e' },
    actor: ADMIN,
  });
  assert.strictEqual(stagingRes.status, 201, JSON.stringify(stagingRes.json));
  const prodRes = await s.api('POST', '/api/knowledge-bases', { body: { name: '集成测试正式库' }, actor: ADMIN });
  const staging = stagingRes.data.id;
  const prod = prodRes.data.id;
  const target = await s.api('PUT', `/api/knowledge-bases/${staging}`, {
    body: { productionKbId: prod, moveMode: 'reuse_vectors' },
    actor: ADMIN,
  });
  assert.strictEqual(target.status, 200, JSON.stringify(target.json));
  return { staging, prod };
}

async function uploadAndComplete(s, staging, name, opts = {}) {
  const form = fileForm({}, name, opts.content || '知识库入库审核演示文本，用于端到端验证。');
  const headers = opts.scenario ? { 'x-mock-scenario': opts.scenario } : {};
  const up = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, { form, actor: OPERATOR, headers });
  assert.strictEqual(up.status, 200, JSON.stringify(up.json));
  const docId = up.data.id;
  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 99 }, actor: OPERATOR });
  const refreshed = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(refreshed.status, 200, JSON.stringify(refreshed.json));
  return { docId, up: up.data, refreshed: refreshed.data };
}

test('主链路：建库→上传→解析→分析→退回→重审→通过→确认入库→审计', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const health = await s.api('GET', '/api/health');
  assert.strictEqual(health.data.status, 'ok');
  assert.strictEqual(health.data.mode, 'mock');

  // 身份缺失 → 401
  const noIdentity = await fetch(`${s.base}/api/knowledge-bases`);
  assert.strictEqual(noIdentity.status, 401);
  const noIdentityBody = await noIdentity.json();
  assert.strictEqual(noIdentityBody.error.code, 'E_IDENTITY_REQUIRED');

  const { staging, prod } = await setupFlow(s);

  // AC-R09：非法目标（自身）→ 400，且配置未写入
  const badTarget = await s.api('PUT', `/api/knowledge-bases/${staging}`, { body: { productionKbId: staging }, actor: ADMIN });
  assert.strictEqual(badTarget.status, 400);
  assert.match(badTarget.error.message, /不合法/);

  // 建库/设目标需要 Admin
  const operatorCreate = await s.api('POST', '/api/knowledge-bases', { body: { name: 'x' }, actor: OPERATOR });
  assert.strictEqual(operatorCreate.status, 403);
  assert.strictEqual(operatorCreate.error.code, 'E_ROLE_FORBIDDEN');

  // 上传（AC-R11）：返回本地记录，L2=uploaded，含 knowledgeId
  const form = fileForm({}, `主链路-${Date.now()}.txt`, '知识库入库审核演示文本。');
  const up = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, { form, actor: OPERATOR });
  assert.strictEqual(up.status, 200, JSON.stringify(up.json));
  const docId = up.data.id;
  assert.strictEqual(up.data.state, 'uploaded');
  assert.ok(up.data.knowledgeId);
  assert.strictEqual(up.data.source, 'mock');

  // 非法迁移（AC-R34）：uploaded 直接通过 → 409 + allowedActions
  const illegal = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'approve', note: '' },
    actor: REVIEWER,
  });
  assert.strictEqual(illegal.status, 409);
  assert.strictEqual(illegal.error.code, 'E_INVALID_TRANSITION');
  assert.ok(Array.isArray(illegal.error.detail.allowedActions));

  // 刷新推进（AC-R17）：远端 pending → parsing
  const r1 = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(r1.data.state, 'parsing');
  assert.strictEqual(r1.data.parseStatus, 'pending');

  // 推进到解析完成 → 自动分析 → 待审核
  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 99 }, actor: OPERATOR });
  const r2 = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(r2.data.parseStatus, 'completed');
  assert.strictEqual(r2.data.state, 'awaiting_review');
  assert.ok(r2.data.chunkCount > 0);
  assert.ok(r2.data.analysis && r2.data.analysis.risk, '应自动产出分析快照');
  assert.strictEqual(r2.data.analysis.status, 'done');

  // AC-R21：状态校正审计
  const raw = await s.api('GET', `/api/audit?docId=${docId}&view=raw&pageSize=200`, { actor: ADMIN });
  assert.ok(raw.data.items.some((i) => i.action === 'state.reconcile'), '应有 state.reconcile 审计');

  // AC-R22：分块分页
  const chunks = await s.api('GET', `/api/documents/${docId}/chunks?page=1&pageSize=5`, { actor: OPERATOR });
  assert.strictEqual(chunks.data.items.length, 5);
  assert.ok(chunks.data.total > 5);
  assert.ok(typeof chunks.data.items[0].content === 'string');

  // 分析快照可读
  const analysis = await s.api('GET', `/api/documents/${docId}/analysis`, { actor: OPERATOR });
  assert.strictEqual(analysis.status, 200);
  assert.strictEqual(analysis.data.analyzerVersion, 'analyzer-v1');
  assert.ok(analysis.data.coverage.ratio > 0);

  // AC-R31：退回备注 < 10 字 → 400
  const shortNote = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'return', note: '太短' },
    actor: REVIEWER,
  });
  assert.strictEqual(shortNote.status, 400);
  assert.strictEqual(shortNote.error.code, 'E_NOTE_REQUIRED');

  // AC-R30：operator 审核 → 403 + role.denied 审计
  const forbidden = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'return', note: '格式错乱需要重新导出后重传' },
    actor: OPERATOR,
  });
  assert.strictEqual(forbidden.status, 403);
  assert.strictEqual(forbidden.error.code, 'E_ROLE_FORBIDDEN');
  const deniedAudit = await s.api('GET', `/api/audit?docId=${docId}&action=role.denied`, { actor: ADMIN });
  assert.ok(deniedAudit.data.items.length >= 1, '越权尝试必须留痕');

  // AC-R32：正常退回
  const returned = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'return', note: '第三章格式错乱，请重新导出后重传' },
    actor: REVIEWER,
  });
  assert.strictEqual(returned.status, 200);
  assert.strictEqual(returned.data.state, 'returned');
  assert.strictEqual(returned.data.review.conclusion, 'return');
  assert.strictEqual(returned.data.review.note, '第三章格式错乱，请重新导出后重传');

  // AC-R33：重新分析 → 自动回到待审核，且两条审计
  const re = await s.api('POST', `/api/documents/${docId}/analyze`, { actor: REVIEWER });
  assert.strictEqual(re.status, 200);
  assert.strictEqual(re.data.state, 'awaiting_review');
  const raw2 = await s.api('GET', `/api/audit?docId=${docId}&view=raw&pageSize=300`, { actor: ADMIN });
  const reanalyze = raw2.data.items.filter((i) => i.action === 'review.reanalyze');
  const resubmit = raw2.data.items.filter((i) => i.action === 'review.resubmit');
  assert.ok(reanalyze.length >= 1, '应有 review.reanalyze 审计');
  assert.ok(resubmit.length >= 1, '应有 review.resubmit 审计');

  // AC-R29：通过
  const approved = await s.api('POST', `/api/documents/${docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  assert.strictEqual(approved.status, 200);
  assert.strictEqual(approved.data.state, 'approved');
  assert.strictEqual(approved.data.review.by.name, REVIEWER.name);

  // AC-R35：reviewer 入库 → 403
  const reviewerIngest = await s.api('POST', `/api/documents/${docId}/ingest`, { body: {}, actor: REVIEWER });
  assert.strictEqual(reviewerIngest.status, 403);

  // AC-R37：admin 入库 → 任务 + 轮询至 confirmed
  const ingest = await s.api('POST', `/api/documents/${docId}/ingest`, { body: {}, actor: ADMIN });
  assert.strictEqual(ingest.status, 200, JSON.stringify(ingest.json));
  assert.strictEqual(ingest.data.state, 'ingesting');
  assert.ok(ingest.data.ingest.taskId);

  // 入库中重复提交 → 409
  const dupIngest = await s.api('POST', `/api/documents/${docId}/ingest`, { body: {}, actor: ADMIN });
  assert.strictEqual(dupIngest.status, 409);
  assert.strictEqual(dupIngest.error.code, 'E_INVALID_TRANSITION');

  await s.api('POST', '/api/mock/advance', { body: { steps: 99 }, actor: ADMIN });
  const ingestView = await s.api('GET', `/api/documents/${docId}/ingest`, { actor: ADMIN });
  assert.strictEqual(ingestView.data.status, 'completed');
  assert.strictEqual(ingestView.data.targetKbId, prod);
  assert.strictEqual(ingestView.data.targetParsed, true);
  assert.strictEqual(ingestView.data.confirmed, true);
  assert.strictEqual(ingestView.data.state, 'confirmed');

  // AC-R40：审计 ≥ 8 条且字段齐全
  const audit = await s.api('GET', `/api/audit?docId=${docId}&pageSize=200`, { actor: ADMIN });
  const items = audit.data.items;
  assert.ok(items.length >= 8, `审计至少 8 条，实际 ${items.length}`);
  const actions = new Set(items.map((i) => i.action));
  for (const need of ['upload.file', 'parse.completed', 'analysis.done', 'review.return', 'review.reanalyze', 'review.resubmit', 'review.approve', 'ingest.submit', 'ingest.done']) {
    assert.ok(actions.has(need), `审计缺少动作 ${need}`);
  }
  for (const item of items) {
    for (const field of ['actor', 'role', 'action', 'at', 'note', 'source', 'result']) {
      assert.ok(Object.prototype.hasOwnProperty.call(item, field), `审计记录缺少字段 ${field}`);
    }
    assert.strictEqual(item.source, 'mock');
    assert.ok(!Number.isNaN(Date.parse(item.at)));
  }
});

test('审计 append-only：不提供修改/删除路由', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  for (const method of ['PUT', 'DELETE', 'PATCH']) {
    const res = await s.api(method, '/api/audit', { body: {}, actor: ADMIN });
    assert.ok([404, 405].includes(res.status), `${method} /api/audit 应被拒绝，实际 ${res.status}`);
  }
  const before = await s.api('GET', '/api/audit?pageSize=200', { actor: ADMIN });
  const count = before.data.total;
  await s.api('DELETE', '/api/audit', { body: {}, actor: ADMIN });
  const after = await s.api('GET', '/api/audit?pageSize=200', { actor: ADMIN });
  assert.strictEqual(after.data.total, count, '记录数不得变化');
});

test('AC-R14/R15/R16：重复上传 409、超限 413、未配置 503', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const { staging } = await setupFlow(s);
  const name = `重复-${Date.now()}.txt`;
  const first = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, { form: fileForm({}, name, 'abc'), actor: OPERATOR });
  assert.strictEqual(first.status, 200);
  const second = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, { form: fileForm({}, name, 'abc'), actor: OPERATOR });
  assert.strictEqual(second.status, 409);
  assert.strictEqual(second.error.code, 'E_DUPLICATE_DOCUMENT');
  const list = await s.api('GET', `/api/knowledge-bases/${staging}/documents`, { actor: OPERATOR });
  assert.strictEqual(list.data.total, 1, '重复上传不得产生第二条本地记录');

  // 超限：单独起一个 MAX_UPLOAD_BYTES=1024 的 server
  const small = await startServer({ MAX_UPLOAD_BYTES: '1024' });
  t.after(() => small.close());
  const { staging: smallStaging } = await setupFlow(small);
  const big = await small.api('POST', `/api/knowledge-bases/${smallStaging}/documents/file`, {
    form: fileForm({}, 'big.txt', 'x'.repeat(4096)),
    actor: OPERATOR,
  });
  assert.strictEqual(big.status, 413);
  assert.match(big.error.message, /1024/, '错误信息应给出配置的具体上限值');

  // 未配置连接（real 模式但无 endpoint/key）→ 503 E_NOT_CONFIGURED（不是“上传失败”）
  const unconfigured = await startServer({ WEKNORA_MODE: 'real', WEKNORA_ENDPOINT: '', WEKNORA_API_KEY: '' });
  t.after(() => unconfigured.close());
  const kbList = await unconfigured.api('GET', '/api/knowledge-bases', { actor: ADMIN });
  assert.strictEqual(kbList.status, 503);
  assert.strictEqual(kbList.error.code, 'E_NOT_CONFIGURED');
  const uploadAttempt = await unconfigured.api('POST', '/api/knowledge-bases/kb_x/documents/file', {
    form: fileForm({}, 'a.txt', 'abc'),
    actor: OPERATOR,
  });
  assert.strictEqual(uploadAttempt.status, 503);
  assert.strictEqual(uploadAttempt.error.code, 'E_NOT_CONFIGURED');
});

test('AC-R23/R24/R26：阻断项与低覆盖率禁止通过', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const { staging } = await setupFlow(s);

  // 0 分块 → R1 blocker → 通过 422
  const empty = await uploadAndComplete(s, staging, `空文档-${Date.now()}.pdf`, { scenario: 'empty_doc' });
  assert.ok(empty.refreshed.analysis.blockers >= 1);
  assert.ok(empty.refreshed.analysis.blockerRules.includes('R1'));
  assert.strictEqual(empty.refreshed.analysis.risk, 'high');
  const approveEmpty = await s.api('POST', `/api/documents/${empty.docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  assert.strictEqual(approveEmpty.status, 422);
  assert.strictEqual(approveEmpty.error.code, 'E_BLOCKERS_PRESENT');
  assert.deepStrictEqual(approveEmpty.error.detail.rules.includes('R1'), true);

  // 乱码 → R6 blocker
  const garbled = await uploadAndComplete(s, staging, `乱码-${Date.now()}.txt`, { scenario: 'garbled' });
  assert.ok(garbled.refreshed.analysis.blockerRules.includes('R6'));
  const approveGarbled = await s.api('POST', `/api/documents/${garbled.docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  assert.strictEqual(approveGarbled.status, 422);
  assert.strictEqual(approveGarbled.error.code, 'E_BLOCKERS_PRESENT');

  // 覆盖率 66.7% → 风险封顶 medium，可审核
  const overCap = await uploadAndComplete(s, staging, `超上限-${Date.now()}.md`, { scenario: 'over_cap_chunks' });
  assert.deepStrictEqual(overCap.refreshed.analysis.coverage, { fetched: 200, total: 300, ratio: 0.6667 });
  assert.strictEqual(overCap.refreshed.analysis.risk, 'medium');
  assert.strictEqual(overCap.refreshed.state, 'awaiting_review');

  // 覆盖率 20% < 50% → 停留 analyzing；尝试通过 → 422 E_COVERAGE_TOO_LOW
  const huge = await uploadAndComplete(s, staging, `巨量-${Date.now()}.md`, { scenario: 'huge_chunks' });
  assert.strictEqual(huge.refreshed.state, 'analyzing');
  assert.strictEqual(huge.refreshed.analysis.status, 'partial');
  assert.strictEqual(huge.refreshed.analysis.coverage.ratio, 0.2);
  const approveHuge = await s.api('POST', `/api/documents/${huge.docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  assert.strictEqual(approveHuge.status, 422);
  assert.strictEqual(approveHuge.error.code, 'E_COVERAGE_TOO_LOW');

  // AC-R28：分块接口失败 → 停留 analyzing + analysis.status=failed
  const normal = await uploadAndComplete(s, staging, `分块失败-${Date.now()}.txt`);
  assert.strictEqual(normal.refreshed.state, 'awaiting_review');
  const failAnalyze = await s.api('POST', `/api/documents/${normal.docId}/analyze`, {
    actor: REVIEWER,
    headers: { 'x-mock-scenario': 'chunk_list_failed' },
  });
  assert.ok(failAnalyze.status >= 400, '分块失败应返回可读错误');
  const after = await s.api('GET', `/api/documents/${normal.docId}`, { actor: REVIEWER });
  assert.strictEqual(after.data.state, 'analyzing', '不得进入 awaiting_review');
  assert.strictEqual(after.data.analysis.status, 'failed');
});

test('AC-R36/R38/R39：无合法目标 422、入库失败可重试、目标解析中不置 confirmed', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  // 使用 mock 种子中未配置目标的库 kb_demo2
  const form = fileForm({}, `无目标-${Date.now()}.txt`, '内容');
  const up = await s.api('POST', '/api/knowledge-bases/kb_demo2/documents/file', { form, actor: OPERATOR });
  assert.strictEqual(up.status, 200);
  const docId = up.data.id;
  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 99 }, actor: OPERATOR });
  await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  const approved = await s.api('POST', `/api/documents/${docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  assert.strictEqual(approved.data.state, 'approved');
  const ingest = await s.api('POST', `/api/documents/${docId}/ingest`, { body: {}, actor: ADMIN });
  assert.strictEqual(ingest.status, 422);
  assert.strictEqual(ingest.error.code, 'E_NO_INGEST_TARGET');
  assert.match(ingest.error.detail.reason, /未配置正式库/);
  const detail = await s.api('GET', `/api/documents/${docId}`, { actor: ADMIN });
  const ingestAction = detail.data.allowedActions.find((a) => a.action === 'ingest');
  assert.ok(ingestAction, 'admin 应看到入库动作（禁用态）');
  assert.strictEqual(ingestAction.enabled, false);
  assert.strictEqual(ingestAction.reasonCode, 'E_NO_INGEST_TARGET');

  // AC-R38：move_failed → ingest_failed，结论保留，可重试
  const { staging, prod } = await setupFlow(s, { stagingName: '失败重试用例库' });
  const doc2 = await uploadAndComplete(s, staging, `移动失败-${Date.now()}.txt`);
  await s.api('POST', `/api/documents/${doc2.docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  const failIngest = await s.api('POST', `/api/documents/${doc2.docId}/ingest`, {
    body: {},
    actor: ADMIN,
    headers: { 'x-mock-scenario': 'move_failed' },
  });
  assert.strictEqual(failIngest.status, 200);
  await s.api('POST', '/api/mock/advance', { body: { steps: 99 }, actor: ADMIN });
  const failedView = await s.api('GET', `/api/documents/${doc2.docId}/ingest`, { actor: ADMIN });
  assert.strictEqual(failedView.data.state, 'ingest_failed');
  const failedDetail = await s.api('GET', `/api/documents/${doc2.docId}`, { actor: ADMIN });
  assert.strictEqual(failedDetail.data.review.conclusion, 'approve', '审核结论必须保留');
  const retryIngest = await s.api('POST', `/api/documents/${doc2.docId}/ingest`, { body: {}, actor: ADMIN });
  assert.strictEqual(retryIngest.status, 200);
  assert.strictEqual(retryIngest.data.state, 'ingesting');
  await s.api('POST', '/api/mock/advance', { body: { steps: 99 }, actor: ADMIN });
  const confirmed = await s.api('GET', `/api/documents/${doc2.docId}/ingest`, { actor: ADMIN });
  assert.strictEqual(confirmed.data.confirmed, true);
  const retryAudit = await s.api('GET', `/api/audit?docId=${doc2.docId}&action=retry.ingest`, { actor: ADMIN });
  assert.ok(retryAudit.data.items.length >= 1, '重试入库必须写审计');

  // AC-R39：任务完成但目标库仍在解析 → 保持 ingesting + target_parsing
  const doc3 = await uploadAndComplete(s, staging, `目标解析中-${Date.now()}.txt`);
  await s.api('POST', `/api/documents/${doc3.docId}/review`, { body: { decision: 'approve', note: '' }, actor: REVIEWER });
  const parsingIngest = await s.api('POST', `/api/documents/${doc3.docId}/ingest`, {
    body: {},
    actor: ADMIN,
    headers: { 'x-mock-scenario': 'move_target_parsing' },
  });
  assert.strictEqual(parsingIngest.status, 200);
  await s.api('POST', '/api/mock/advance', { body: { steps: 99 }, actor: ADMIN });
  const parsingView = await s.api('GET', `/api/documents/${doc3.docId}/ingest`, { actor: ADMIN });
  assert.strictEqual(parsingView.data.status, 'completed');
  assert.strictEqual(parsingView.data.targetParsed, false);
  assert.strictEqual(parsingView.data.confirmed, false);
  assert.strictEqual(parsingView.data.state, 'ingesting');
  assert.match(parsingView.data.message, /目标库解析中/);
  const stillIngesting = await s.api('GET', `/api/documents/${doc3.docId}`, { actor: ADMIN });
  assert.strictEqual(stillIngesting.data.state, 'ingesting');
  assert.strictEqual(stillIngesting.data.ingest.targetParsed, false);
});

test('AC-R04/R05：地址语法失败不发请求；凭据只回掩码且不出现在响应/HTML', async (t) => {
  const { startFakeUpstream } = require('./helpers/fake-upstream');
  const upstream = await startFakeUpstream();
  t.after(() => upstream.close());

  const s = await startServer({
    WEKNORA_MODE: 'real',
    WEKNORA_ENDPOINT: upstream.url,
    WEKNORA_API_KEY: 'sk-plaintext-secret-9f8e7d6c',
  });
  t.after(() => s.close());

  // 语法错误：保存被拒，且不发出任何上游请求
  const badSave = await s.api('PUT', '/api/config', { body: { endpoint: 'localhost:8080' }, actor: ADMIN });
  assert.strictEqual(badSave.status, 400);
  assert.match(badSave.error.message, /http/);

  const badTest = await s.api('POST', '/api/config/test', { body: { endpoint: 'localhost:8080' }, actor: ADMIN });
  assert.strictEqual(badTest.status, 200);
  assert.strictEqual(badTest.data.connected, false);
  const syntaxCheck = badTest.data.checks.find((c) => c.id === 'syntax');
  assert.strictEqual(syntaxCheck.status, 'fail');
  assert.strictEqual(upstream.requests.length, 0, '语法失败不得发起上游请求（AC-R04）');

  // 掩码：读接口只回掩码
  const cfg = await s.api('GET', '/api/config', { actor: ADMIN });
  assert.ok(!JSON.stringify(cfg.json).includes('sk-plaintext-secret-9f8e7d6c'), '响应不得包含完整 key');
  assert.strictEqual(cfg.data.credentialMasked, '••••7d6c', '掩码只保留末 4 位');

  // SD-02 字段级授权：operator 可改自己的名字/角色，但改敏感字段必须 Admin
  const selfRename = await s.api('PUT', '/api/config', { body: { operator: { name: '王运营', role: 'operator' } }, actor: OPERATOR });
  assert.strictEqual(selfRename.status, 200, JSON.stringify(selfRename.json));
  assert.strictEqual(selfRename.data.operator.name, '王运营');
  const operatorEndpoint = await s.api('PUT', '/api/config', { body: { endpoint: 'http://127.0.0.1:1' }, actor: OPERATOR });
  assert.strictEqual(operatorEndpoint.status, 403);
  assert.strictEqual(operatorEndpoint.error.code, 'E_ROLE_FORBIDDEN');

  // HTML 静态资源不得包含凭据
  const html = await fetch(`${s.base}/`).then((r) => r.text());
  const script = await fetch(`${s.base}/app.js`).then((r) => r.text());
  assert.ok(!html.includes('sk-plaintext-secret'));
  assert.ok(!script.includes('sk-plaintext-secret'));

  // 测试连接（真实模式，上游返回 401）→ 明确 401 而不是网络错误
  upstream.setHandler((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 1001, message: 'invalid api key' }));
  });
  const authTest = await s.api('POST', '/api/config/test', { actor: ADMIN });
  assert.strictEqual(authTest.data.connected, false);
  const authCheck = authTest.data.checks.find((c) => c.id === 'auth');
  assert.strictEqual(authCheck.status, 'fail');
  assert.strictEqual(authCheck.code, 'E_AUTH_401');
  assert.match(authCheck.advice, /API Key/);
});

test('审计写失败时动作整体拒绝（无痕不动作）', async (t) => {
  const s = await startServer({ WEKNORA_TEST_AUDIT_FAIL: '1' });
  t.after(() => s.close());
  const { staging } = await (async () => {
    // 建库需要写审计，会先失败，因此直接使用 mock 种子库
    return { staging: 'kb_demo1' };
  })();

  // U-2 播种后 /api/documents 不再为 0：用「前后差值 0」表达同一意图（更严格）
  const before = await s.api('GET', `/api/documents`, { actor: ADMIN });
  const form = fileForm({}, `无痕-${Date.now()}.txt`, '内容');
  const up = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, { form, actor: OPERATOR });
  assert.strictEqual(up.status, 500);
  assert.strictEqual(up.error.code, 'E_AUDIT_UNAVAILABLE');

  const docs = await s.api('GET', `/api/documents`, { actor: ADMIN });
  assert.strictEqual(docs.data.total, before.data.total, '审计不可写时不得产生任何新的本地记录');
});

test('AC-R16/R12/R13：URL 与 Markdown 上传、草稿提示、空内容 400', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const { staging } = await setupFlow(s);

  const urlUp = await s.api('POST', `/api/knowledge-bases/${staging}/documents/url`, {
    body: { url: 'https://example.com/doc.md', title: 'URL 文档' },
    actor: OPERATOR,
  });
  assert.strictEqual(urlUp.status, 200);
  assert.strictEqual(urlUp.data.state, 'uploaded');
  assert.strictEqual(urlUp.data.sourceType, 'url');

  const badUrl = await s.api('POST', `/api/knowledge-bases/${staging}/documents/url`, { body: { url: 'not-a-url' }, actor: OPERATOR });
  assert.strictEqual(badUrl.status, 400);

  const md = await s.api('POST', `/api/knowledge-bases/${staging}/documents/markdown`, {
    body: { title: '手工文档', content: '# 标题\n正文', status: 'publish' },
    actor: OPERATOR,
  });
  assert.strictEqual(md.status, 200);
  assert.strictEqual(md.data.sourceType, 'markdown');

  const draft = await s.api('POST', `/api/knowledge-bases/${staging}/documents/markdown`, {
    body: { title: '草稿', content: '# 草稿内容', status: 'draft' },
    actor: OPERATOR,
  });
  assert.strictEqual(draft.status, 200);
  assert.match(draft.data.draftHint, /草稿不参与检索/);

  const emptyContent = await s.api('POST', `/api/knowledge-bases/${staging}/documents/markdown`, {
    body: { title: 'x', content: '   ', status: 'publish' },
    actor: OPERATOR,
  });
  assert.strictEqual(emptyContent.status, 400);

  // FAQ 类型库不允许上传
  const faqUpload = await s.api('POST', '/api/knowledge-bases/kb_demo_faq/documents/markdown', {
    body: { title: 'x', content: '正文', status: 'publish' },
    actor: OPERATOR,
  });
  assert.strictEqual(faqUpload.status, 400);
});

test('停滞与解析失败分支：stalled 标记、retry.parse 审计', async (t) => {
  const s = await startServer({ STALL_AFTER_MS: '1' });
  t.after(() => s.close());
  const { staging } = await setupFlow(s);

  // 停滞：停留 processing，静默超阈值后标记 stalled（不自动取消）
  const form = fileForm({}, `停滞-${Date.now()}.txt`, '内容');
  const up = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, { form, actor: OPERATOR, headers: { 'x-mock-scenario': 'stalled' } });
  const docId = up.data.id;
  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 99 }, actor: OPERATOR });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const refreshed = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(refreshed.data.state, 'parsing');
  assert.strictEqual(refreshed.data.stalled, true);
  assert.match(refreshed.data.stalledLabel, /疑似停滞/);

  // 解析失败 → retry.parse → parsing
  const failedForm = fileForm({}, `失败-${Date.now()}.pdf`, '内容');
  const failedUp = await s.api('POST', `/api/knowledge-bases/${staging}/documents/file`, {
    form: failedForm,
    actor: OPERATOR,
    headers: { 'x-mock-scenario': 'parse_failed' },
  });
  const failedId = failedUp.data.id;
  await s.api('POST', '/api/mock/advance', { body: { docId: failedId, steps: 99 }, actor: OPERATOR });
  const failedDoc = await s.api('POST', `/api/documents/${failedId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(failedDoc.data.state, 'parse_failed');
  assert.ok(failedDoc.data.errorMessage);

  const retried = await s.api('POST', `/api/documents/${failedId}/retry`, { body: { target: 'parse' }, actor: OPERATOR });
  assert.strictEqual(retried.status, 200);
  assert.strictEqual(retried.data.state, 'parsing');
  const retryAudit = await s.api('GET', `/api/audit?docId=${failedId}&action=retry.parse`, { actor: ADMIN });
  assert.ok(retryAudit.data.items.length >= 1);
});
