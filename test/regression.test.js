'use strict';

/**
 * 本轮缺陷的回归用例（B-1 / B-2 / M-1 / M-2 / M-3 / U-2）。
 * U-1 见 test/hidden-cascade.test.js（无浏览器环境，按 CSS 级联求值，属降级证据）。
 *
 * 约定：等待一律用确定性推进（POST /api/mock/advance + 轮询断言），不用固定 sleep。
 */

const test = require('node:test');
const assert = require('node:assert');

const { startServer, fileForm, ADMIN, REVIEWER, OPERATOR } = require('./helpers/server');
const { startFakeUpstream, json } = require('./helpers/fake-upstream');
const { DocumentService } = require('../src/domain/documents');
const { AppError, normalizeError } = require('../src/domain/errors');
const { normalizeMoveTask } = require('../src/adapters/shape');

/** 上传一份 Markdown（可带 mock 场景），推进到解析完成并 refresh，返回本地文档 id。 */
async function uploadMarkdownScenario(s, kbId, scenario) {
  const mk = await s.api('POST', `/api/knowledge-bases/${kbId}/documents/markdown`, {
    actor: OPERATOR,
    headers: { 'x-mock-scenario': scenario },
    body: {
      title: `回归-${scenario}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.md`,
      content: '# 回归\n正文',
      status: 'publish',
    },
  });
  assert.strictEqual(mk.status, 200, JSON.stringify(mk.json));
  const docId = mk.data.id;
  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 6 }, actor: OPERATOR });
  const refreshed = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(refreshed.status, 200, JSON.stringify(refreshed.json));
  return docId;
}

async function uploadHappyAndComplete(s, kbId, name) {
  const up = await s.api('POST', `/api/knowledge-bases/${kbId}/documents/file`, {
    form: fileForm({}, name, '知识库入库审核演示文本，用于回归验证。'),
    actor: OPERATOR,
  });
  assert.strictEqual(up.status, 200, JSON.stringify(up.json));
  const docId = up.data.id;
  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 99 }, actor: OPERATOR });
  const refreshed = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(refreshed.status, 200, JSON.stringify(refreshed.json));
  return docId;
}

// ---------------- M-5 ----------------

test('M-5：低覆盖率文案集中在 copy.js，并按 analysis.status 分支', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const copyCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'copy.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(copyCode, sandbox);
  const review = sandbox.window.COPY.review;

  for (const key of ['coverageLow', 'analysisFailed', 'analysisRunning', 'parseFailed', 'reviewerOnly', 'notStarted', 'notReady']) {
    assert.ok(review && review[key], `copy.review.${key} 缺失`);
  }
  for (const token of ['{fetched}', '{total}', '{pct}', '{min}']) {
    assert.ok(review.coverageLow.includes(token), `coverageLow 必须包含占位 ${token}，以便给出「已分析 200/1000（20%）」`);
  }

  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  // 文案必须来自 copy.js（不散落硬编码），且覆盖 partial/failed 两个分支
  assert.ok(app.includes('C.review.coverageLow'), 'app.js 必须使用 copy.review.coverageLow');
  assert.ok(app.includes('C.review.reviewerOnly'), 'app.js 必须使用 copy.review.reviewerOnly（operator 视角）');
  assert.ok(app.includes('C.review.analysisFailed'), 'app.js 必须使用 copy.review.analysisFailed');
  assert.ok(!app.includes('解析与分析完成后进入审核'), 'app.js 不得再硬编码「解析与分析完成后进入审核」（低覆盖率时误导）');
});

test('真实文档缺少 chunk_count 时，列表/详情用分析快照的分块总数兜底', () => {
  const svc = Object.create(DocumentService.prototype);
  const doc = { remote: { chunkCount: null }, analysis: { coverage: { total: 1 } } };
  assert.strictEqual(svc.chunkCountFor(doc), 1);
  assert.strictEqual(svc.chunkCountFor({ remote: { chunkCount: 5 }, analysis: { coverage: { total: 4 } } }), 5);
  assert.strictEqual(svc.chunkCountFor({ remote: null, analysis: { coverage: { total: 4 } } }), null);
});

// ---------------- B-1 ----------------

test('B-1：低覆盖率文档 return 200 / reject 200 / approve 仍 422', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const docId = await uploadMarkdownScenario(s, 'kb_demo1', 'huge_chunks');
  const detail = await s.api('GET', `/api/documents/${docId}`, { actor: REVIEWER });
  assert.strictEqual(detail.data.state, 'analyzing');
  assert.strictEqual(detail.data.analysis.status, 'partial');
  assert.deepStrictEqual(detail.data.analysis.coverage, { fetched: 200, total: 1000, ratio: 0.2 });

  const byAction = Object.fromEntries(detail.data.allowedActions.map((a) => [a.action, a]));
  assert.strictEqual(byAction.approve.enabled, false, 'approve 必须禁用');
  assert.strictEqual(byAction.approve.reasonCode, 'E_COVERAGE_TOO_LOW');
  assert.strictEqual(byAction.return.enabled, true);
  assert.strictEqual(byAction.reject.enabled, true);

  // approve 必须仍是 422（不得变成 200/403/409）
  const approve = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'approve', note: '' },
    actor: REVIEWER,
  });
  assert.strictEqual(approve.status, 422);
  assert.strictEqual(approve.error.code, 'E_COVERAGE_TOO_LOW');

  // return → 200 + state=returned + 审计 from=analyzing
  const ret = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'return', note: '覆盖率仅 20%，请补充资料后重新上传' },
    actor: REVIEWER,
  });
  assert.strictEqual(ret.status, 200, JSON.stringify(ret.json));
  assert.strictEqual(ret.data.state, 'returned');
  const audit = await s.api('GET', `/api/audit?docId=${docId}&action=review.return&view=raw&pageSize=50`, { actor: ADMIN });
  assert.ok(audit.data.items.length >= 1, '必须写 review.return 审计');
  assert.strictEqual(audit.data.items[0].detail.from, 'analyzing');

  // returned 后 operator 重新提交仍受覆盖率守卫 → 422（不得是 500/403）
  const resubmit = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'resubmit', note: '' },
    actor: OPERATOR,
  });
  assert.strictEqual(resubmit.status, 422);
  assert.strictEqual(resubmit.error.code, 'E_COVERAGE_TOO_LOW');

  // 另一篇同场景文档：reject → 200 rejected（终态）
  const doc2 = await uploadMarkdownScenario(s, 'kb_demo1', 'huge_chunks');
  const rej = await s.api('POST', `/api/documents/${doc2}/review`, {
    body: { decision: 'reject', note: '分块过多且只拉到 20%，请拆分文档后重新提交' },
    actor: REVIEWER,
  });
  assert.strictEqual(rej.status, 200, JSON.stringify(rej.json));
  assert.strictEqual(rej.data.state, 'rejected');
});

// ---------------- B-2 ----------------

function makeIngestHarness({ getDocument, listDocuments, progress, moveDocuments }) {
  const docs = [];
  const audits = [];
  const configRepo = {
    get: () => ({
      limits: { fetchCapChunks: 200, riskCapCoverage: 80, approveCoverageMin: 50, stallAfterMs: 600000, maxUploadBytes: 20971520 },
    }),
  };
  const docsRepo = {
    all: () => docs,
    get: (id) => docs.find((d) => d.id === id) || null,
    findByKnowledgeId: (k) => docs.find((d) => d.knowledgeId === k) || null,
    save: async (doc) => {
      const idx = docs.findIndex((d) => d.id === doc.id);
      if (idx === -1) docs.push(doc);
      else docs[idx] = doc;
      return doc;
    },
  };
  const audit = {
    record: async (entry) => audits.push(entry),
    withAction: async (meta, fn) => (await fn()).value,
  };
  const service = new DocumentService({
    configRepo,
    docsRepo,
    analysisRepo: { save: async () => {} },
    kbsRepo: { get: () => null },
    kbService: { effectiveProductionKbId: async () => null, checkTarget: async () => ({ ok: true }) },
    adapter: {
      source: 'stub',
      getDocument,
      listDocuments,
      getMoveProgress: async () => progress,
      moveDocuments: moveDocuments || (async () => progress),
    },
    audit,
  });
  return { service, docs, audits };
}

function ingestingDoc() {
  return {
    id: 'doc_b2',
    kbId: 'kb_src',
    knowledgeId: 'kn_src',
    title: '同名文档.txt',
    state: 'ingesting',
    remote: { parseStatus: 'completed' },
    analysis: null,
    review: null,
    reviewHistory: [],
    ingest: { taskId: 'mv1', targetKbId: 'kb_prod', status: 'processing', progress: 50, targetParsed: null },
    flags: {},
    updatedAt: new Date().toISOString(),
  };
}

test('B-2：目标库同名不同 id 不得置 confirmed（不写 ingest.done）', async () => {
  const { service, docs, audits } = makeIngestHarness({
    getDocument: async () => {
      throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: 'kn_src' } });
    },
    // 目标库里确实有一篇同名文档，但它是另一篇（id 不同）
    listDocuments: async () => ({
      items: [{ id: 'kn_other', title: '同名文档.txt', fileName: '同名文档.txt', parseStatus: 'completed' }],
      total: 1,
    }),
    progress: { id: 'mv1', status: 'completed', progress: 100, total: 1, processed: 1, failed: 0 },
  });
  const doc = ingestingDoc();
  docs.push(doc);

  const res = await service.checkTargetParsed(doc);
  assert.notStrictEqual(res.parsed, true, '同名不同 id 不得视为已解析');
  assert.strictEqual(res.parsed, null);
  assert.strictEqual(res.reason, 'not_visible_in_target');
  assert.notStrictEqual(res.reason, 'matched_by_keyword');

  await service.pollIngest('doc_b2', ADMIN);
  assert.strictEqual(doc.state, 'ingesting', '必须停留在 ingesting');
  assert.notStrictEqual(doc.ingest.targetParsed, true);
  assert.strictEqual(audits.some((a) => a.action === 'ingest.done'), false, '不得写 ingest.done');
  assert.match(doc.ingest.message, /暂不计入已入库/);
});

test('B-2：同一篇文档解析完成时仍正常置 confirmed（正向路径不回归）', async () => {
  const { service, docs, audits } = makeIngestHarness({
    getDocument: async () => ({ id: 'kn_src', kbId: 'kb_prod', parseStatus: 'completed' }),
    listDocuments: async () => ({ items: [], total: 0 }),
    progress: { id: 'mv1', status: 'completed', progress: 100, total: 1, processed: 1, failed: 0 },
  });
  const doc = ingestingDoc();
  docs.push(doc);

  const res = await service.checkTargetParsed(doc);
  assert.strictEqual(res.parsed, true);
  assert.strictEqual(res.parseStatus, 'completed');

  await service.pollIngest('doc_b2', ADMIN);
  assert.strictEqual(doc.state, 'confirmed');
  assert.strictEqual(doc.ingest.targetParsed, true);
  assert.strictEqual(audits.some((a) => a.action === 'ingest.done'), true);
});

// ---------------- N-1（评审新增风险） ----------------

test('N-1：目标侧 id 只认显式字段，且无法核实时不得宣称「已移入正式库」', async () => {
  // 1) 归一化层：`knowledge_ids` 是待移动的源 id，绝不当目标侧 id
  assert.strictEqual(
    normalizeMoveTask({ id: 'mv1', status: 'completed', knowledge_ids: ['kn_src'] }).targetKnowledgeId,
    null,
    'knowledge_ids 不得被当成 targetKnowledgeId',
  );
  assert.strictEqual(
    normalizeMoveTask({ id: 'mv2', status: 'completed', knowledge_ids: ['kn_src'], target_knowledge_id: 'kn_dst' }).targetKnowledgeId,
    'kn_dst',
    '显式 target_knowledge_id 必须被采用',
  );

  // 2) 端到端：move 任务回显 knowledge_ids（源 id），源文档仍在源库 → 不得置 confirmed、不得谎称已移入
  const { service, docs, audits } = makeIngestHarness({
    getDocument: async (id) => {
      if (id === 'kn_src') return { id: 'kn_src', kbId: 'kb_src', parseStatus: 'completed' };
      throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: id } });
    },
    listDocuments: async () => ({ items: [], total: 0 }),
    progress: { id: 'mv1', status: 'completed', progress: 100, total: 1, processed: 1, knowledge_ids: ['kn_src'] },
  });
  const doc = {
    ...ingestingDoc(),
    id: 'doc_n1',
    state: 'approved',
    ingest: null,
  };
  docs.push(doc);

  await service.submitIngest('doc_n1', ADMIN);
  assert.strictEqual(doc.ingest.targetKnowledgeId, null, '提交时不得把源 id 当目标 id');
  await service.pollIngest('doc_n1', ADMIN);

  assert.strictEqual(doc.state, 'ingesting', '无法核实时必须停留在 ingesting');
  assert.strictEqual(audits.some((a) => a.action === 'ingest.done'), false);
  assert.ok(!doc.ingest.message.includes('已移入正式库'), `不得宣称已移入正式库，实际：${doc.ingest.message}`);
  assert.match(doc.ingest.message, /不在目标库|找不到同一文档|无法确认/);
});

// ---------------- N-2（评审新增风险） ----------------

test('N-2：批量刷新只推进「还可能自动前进」的文档（分析与冻结/终态不再被反复轮询）', async (t) => {
  const s = await startServer(); // MOCK_STAGE_MS=60000：种子不会自己推进，状态由 refresh 驱动
  t.after(() => s.close());

  const list = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
  const byKnowledge = Object.fromEntries(list.data.items.map((d) => [d.knowledgeId, d]));
  // 首屏：已完成解析但尚未分析的文档仍应被自动推进（M-2 不回归）
  assert.strictEqual(byKnowledge.doc_huge.autoAdvance, true);
  assert.strictEqual(byKnowledge.doc_stalled.autoAdvance, false, '冻结/停滞的解析中文档不应参与轮询');

  const first = await s.api('POST', '/api/documents/refresh', { body: { kbId: 'kb_demo1' }, actor: OPERATOR });
  assert.strictEqual(first.status, 200);
  assert.ok(first.data.count >= 5, `首次批量刷新应推进多篇，实际 ${first.data.count}`);
  assert.deepStrictEqual(first.data.failed, [], 'mock 下不应有失败项');

  const listAfter = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
  const after = Object.fromEntries(listAfter.data.items.map((d) => [d.knowledgeId, d]));
  assert.strictEqual(after.doc_huge.state, 'analyzing');
  assert.strictEqual(after.doc_huge.analysisStatus, 'partial');
  assert.strictEqual(after.doc_huge.autoAdvance, false, '分析已产出（partial）后不得再被轮询（N-2）');
  assert.strictEqual(after.doc_ok.autoAdvance, false, '进入 awaiting_review 后不再轮询');
  assert.strictEqual(after.doc_stalled.autoAdvance, false);
  assert.strictEqual(after.doc_backlog.autoAdvance, false, '远端排队中的文档不参与轮询');

  // 连续批量刷新：必须收敛到 0，且不再把 partial 文档拉进来重跑分析
  const counts = [];
  for (let i = 0; i < 3; i += 1) {
    const bulk = await s.api('POST', '/api/documents/refresh', { body: { kbId: 'kb_demo1' }, actor: OPERATOR });
    assert.strictEqual(bulk.status, 200);
    counts.push(bulk.data.count);
    assert.ok(!bulk.data.refreshed.includes(byKnowledge.doc_huge.id), 'partial 文档不得被批量刷新反复推进');
  }
  assert.deepStrictEqual(counts, [0, 0, 0], `批量刷新必须收敛，实际 ${JSON.stringify(counts)}`);

  // 分析失败/低覆盖的审计不得随轮询增长
  const audits = await s.api('GET', `/api/audit?docId=${byKnowledge.doc_huge.id}&action=analysis.failed&view=raw&pageSize=50`, { actor: ADMIN });
  assert.strictEqual(audits.data.items.length, 1, '同一篇文档低覆盖只应留 1 条 analysis.failed，不随轮询放大');

  // 分析失败（上游 5xx）的文档同样不再被自动轮询：否则每 3s 重试一次并追加一条审计（N-2）
  // 用模块级 harness 构造「analyzing + analysis=null + 上游持续 5xx」：refresh 必然把分析打成 failed
  const failedHarness = makeIngestHarness({
    getDocument: async () => ({ id: 'kn_x', kbId: 'kb_demo1', parseStatus: 'completed' }),
    listDocuments: async () => ({ items: [], total: 0 }),
    progress: { id: 'mv0', status: 'processing', progress: 0, total: 1, processed: 0 },
  });
  failedHarness.service.adapter.listChunks = async () => {
    throw new AppError('E_UPSTREAM_5XX', { detail: { endpoint: 'chunks' } });
  };
  const failing = {
    id: 'doc_fail_analysis',
    kbId: 'kb_demo1',
    knowledgeId: 'kn_x',
    title: '分析失败.txt',
    state: 'analyzing',
    remote: { parseStatus: 'completed', chunkCount: 5 },
    analysis: null,
    review: null,
    reviewHistory: [],
    ingest: null,
    flags: {},
    updatedAt: new Date().toISOString(),
  };
  failedHarness.docs.push(failing);

  const round1 = await failedHarness.service.refreshInflight({ kbId: 'kb_demo1', actor: ADMIN });
  assert.deepStrictEqual(round1.refreshed, ['doc_fail_analysis'], '分析未产出时仍应被自动推进');
  assert.strictEqual(failing.analysis.status, 'failed');
  const failedAuditCount = failedHarness.audits.filter((a) => a.action === 'analysis.failed').length;
  assert.strictEqual(failedAuditCount, 1);

  const round2 = await failedHarness.service.refreshInflight({ kbId: 'kb_demo1', actor: ADMIN });
  const round3 = await failedHarness.service.refreshInflight({ kbId: 'kb_demo1', actor: ADMIN });
  assert.deepStrictEqual(round2.refreshed, [], '分析失败后不得再被自动重试');
  assert.deepStrictEqual(round3.refreshed, []);
  assert.strictEqual(
    failedHarness.audits.filter((a) => a.action === 'analysis.failed').length,
    failedAuditCount,
    '重复轮询不得放大 analysis.failed 审计',
  );
  assert.deepStrictEqual(round2.failed, [], '未被选中的文档不应出现在 failed 里（count 只数成功项）');

  // 前端不再整页骨架重绘、有 in-flight 互斥、且轮询判定来自服务端 autoAdvance
  const fs = require('node:fs');
  const path = require('node:path');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(app.includes('docs.filter((d) => d.autoAdvance)'), '列表轮询判定必须用服务端 autoAdvance');
  assert.ok(app.includes('S.polling'), '轮询必须有 in-flight 互斥');
  assert.ok(app.includes('render({ skeleton: false })'), '轮询重绘不得走骨架屏');
});



test('M-1：operator 的 resubmit 与 allowedActions 一致；审核结论动作仍 403', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const docId = await uploadHappyAndComplete(s, 'kb_demo1', `M1-${Date.now()}.txt`);

  // operator 对 awaiting_review 的 approve/return/reject 仍 403，并留 role.denied
  for (const decision of ['approve', 'return', 'reject']) {
    const res = await s.api('POST', `/api/documents/${docId}/review`, {
      body: { decision, note: '这是至少十个字的说明文本' },
      actor: OPERATOR,
    });
    assert.strictEqual(res.status, 403, `${decision} 应 403，实际 ${res.status}`);
    assert.strictEqual(res.error.code, 'E_ROLE_FORBIDDEN');
  }
  const denied = await s.api('GET', `/api/audit?docId=${docId}&action=role.denied`, { actor: ADMIN });
  assert.ok(denied.data.items.length >= 3, '越权尝试必须留痕');

  // reviewer 退回 → returned（说明 ≥10 字）
  const ret = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'return', note: '请重新导出后再提交审核' },
    actor: REVIEWER,
  });
  assert.strictEqual(ret.status, 200, JSON.stringify(ret.json));
  assert.strictEqual(ret.data.state, 'returned');

  // operator 的 allowedActions 必须含 resubmit（UI 与服务端一致）
  const detail = await s.api('GET', `/api/documents/${docId}`, { actor: OPERATOR });
  const resubmitAction = detail.data.allowedActions.find((a) => a.action === 'resubmit');
  assert.ok(resubmitAction, 'operator 应看到 resubmit');
  assert.strictEqual(resubmitAction.enabled, true);

  // operator resubmit → 200（覆盖率达标）+ 审计 actor 为 operator
  const re = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'resubmit', note: '已按意见重做' },
    actor: OPERATOR,
  });
  assert.strictEqual(re.status, 200, JSON.stringify(re.json));
  assert.strictEqual(re.data.state, 'awaiting_review');
  const audit = await s.api('GET', `/api/audit?docId=${docId}&action=review.resubmit&view=raw&pageSize=50`, { actor: ADMIN });
  assert.ok(
    audit.data.items.some((i) => i.actor === OPERATOR.name && i.role === 'operator'),
    'review.resubmit 审计的 actor 应为 operator',
  );

  // 不存在的文档仍 404
  const missing = await s.api('POST', '/api/documents/doc_not_exist/review', {
    body: { decision: 'resubmit', note: '' },
    actor: OPERATOR,
  });
  assert.strictEqual(missing.status, 404);
});

// ---------------- M-2 ----------------

test('M-2：列表在途文档可由批量刷新推进到真实状态（无需手点单篇）', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const up = await s.api('POST', '/api/knowledge-bases/kb_demo1/documents/file', {
    form: fileForm({}, `M2-${Date.now()}.txt`, '列表轮询演示文本。'),
    actor: OPERATOR,
  });
  const docId = up.data.id;

  const listBefore = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
  const rowBefore = listBefore.data.items.find((d) => d.id === docId);
  assert.ok(['uploaded', 'parsing'].includes(rowBefore.state), `初始应为在途，实际 ${rowBefore.state}`);

  await s.api('POST', '/api/mock/advance', { body: { docId, steps: 99 }, actor: OPERATOR });

  // 轮询断言（非固定 sleep）：批量刷新直到列表反映 completed
  let row = null;
  for (let i = 0; i < 5; i += 1) {
    const bulk = await s.api('POST', '/api/documents/refresh', { body: { kbId: 'kb_demo1' }, actor: OPERATOR });
    assert.strictEqual(bulk.status, 200, JSON.stringify(bulk.json));
    assert.ok(bulk.data.count >= 1, '批量刷新至少处理 1 篇在途文档');
    const list = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
    row = list.data.items.find((d) => d.id === docId);
    if (row && row.parseStatus === 'completed') break;
  }
  assert.strictEqual(row.parseStatus, 'completed');
  assert.strictEqual(row.state, 'awaiting_review');

  // 单篇 refresh 不回归
  const single = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(single.status, 200);
  assert.strictEqual(single.data.state, 'awaiting_review');
});

// ---------------- M-3 ----------------

test('M-3：契约违例返回 502 E_CONTRACT_INVALID（refresh 与上传两条路径）', async (t) => {
  const upstream = await startFakeUpstream();
  t.after(() => upstream.close());

  const kb = { id: 'kb1', name: '库-kb1', description: '', type: 'document', embedding_model_id: 'emb_demo', knowledge_count: 1, updated_at: '2026-12-12T00:00:00Z' };
  const doc = {
    id: 'kn1',
    knowledge_base_id: 'kb1',
    file_name: 'a.md',
    file_type: 'md',
    file_size: 10,
    parse_status: 'completed',
    chunk_count: 3,
    created_at: '2026-12-12T00:00:00Z',
    updated_at: '2026-12-12T00:00:00Z',
  };
  upstream.setHandler((req, res, record) => {
    if (req.method === 'GET' && record.path === '/api/v1/knowledge-bases') return json(res, 200, { success: true, data: [kb] });
    if (req.method === 'POST' && record.path === '/api/v1/knowledge-bases/kb1/knowledge/manual') return json(res, 200, { success: true, data: doc });
    if (req.method === 'GET' && record.path === '/api/v1/knowledge/kn1') return json(res, 200, { success: true, data: doc });
    return json(res, 404, { code: 1003, message: 'not found' });
  });

  const s = await startServer({
    WEKNORA_MODE: 'real',
    WEKNORA_ENDPOINT: upstream.url,
    WEKNORA_API_KEY: 'test-key-not-a-real-credential',
  });
  t.after(() => s.close());

  const created = await s.api('POST', '/api/knowledge-bases/kb1/documents/markdown', {
    body: { title: '契约', content: '# 契约', status: 'publish' },
    actor: OPERATOR,
  });
  assert.strictEqual(created.status, 200, JSON.stringify(created.json));
  const docId = created.data.id;

  // 远端返回缺 id → refresh 必须 502 E_CONTRACT_INVALID（不再退化为 500 E_INTERNAL）
  upstream.setHandler((req, res, record) => {
    if (req.method === 'GET' && record.path === '/api/v1/knowledge-bases') return json(res, 200, { success: true, data: [kb] });
    return json(res, 200, { success: true, data: { file_name: 'x.md' } });
  });
  const refreshed = await s.api('POST', `/api/documents/${docId}/refresh`, { actor: OPERATOR });
  assert.strictEqual(refreshed.status, 502, JSON.stringify(refreshed.json));
  assert.strictEqual(refreshed.error.code, 'E_CONTRACT_INVALID');

  // 上传路径同样 502
  const upload = await s.api('POST', '/api/knowledge-bases/kb1/documents/markdown', {
    body: { title: '契约2', content: '# 契约2', status: 'publish' },
    actor: OPERATOR,
  });
  assert.strictEqual(upload.status, 502, JSON.stringify(upload.json));
  assert.strictEqual(upload.error.code, 'E_CONTRACT_INVALID');

  // 未预期异常仍 500 E_INTERNAL，且 reason 截断（不泄露堆栈）
  const normalized = normalizeError(new Error('x'.repeat(500)));
  assert.strictEqual(normalized.code, 'E_INTERNAL');
  assert.strictEqual(normalized.http, 500);
  assert.ok(normalized.detail.reason.length <= 200);
  assert.ok(!normalized.detail.reason.includes('\n    at '), 'detail 不得包含堆栈');
});

// ---------------- U-2 ----------------

test('U-2：卡片计数 = 列表条数，且 mock 种子文档可从列表进入', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const cards = await s.api('GET', '/api/knowledge-bases', { actor: OPERATOR });
  const demo = cards.data.items.find((k) => k.id === 'kb_demo1');
  const list = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });

  assert.strictEqual(demo.documentCount, list.data.total, '卡片计数必须等于列表条数');
  assert.strictEqual(list.data.total, 9, '默认 mock 下 9 篇种子文档应全部在台账内');
  assert.strictEqual(demo.remoteDocumentCount, 9);

  // 种子文档可直接进入详情（演示可用性）
  const seed = list.data.items.find((d) => d.knowledgeId === 'doc_ok');
  assert.ok(seed, '列表必须包含 doc_ok');
  const detail = await s.api('GET', `/api/documents/${seed.id}`, { actor: OPERATOR });
  assert.strictEqual(detail.status, 200);
  assert.strictEqual(detail.data.knowledgeId, 'doc_ok');
  assert.ok(Array.isArray(detail.data.allowedActions));

  // 上传后两侧同步 +1
  const up = await s.api('POST', '/api/knowledge-bases/kb_demo1/documents/file', {
    form: fileForm({}, `U2-${Date.now()}.txt`, '一致性演示文本。'),
    actor: OPERATOR,
  });
  assert.strictEqual(up.status, 200);
  const cards2 = await s.api('GET', '/api/knowledge-bases', { actor: OPERATOR });
  const demo2 = cards2.data.items.find((k) => k.id === 'kb_demo1');
  const list2 = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
  assert.strictEqual(demo2.documentCount, list2.data.total);
  assert.strictEqual(list2.data.total, list.data.total + 1);

  // reset 后仍一致（不出现「卡片有、列表空」）
  const reset = await s.api('POST', '/api/mock/reset', { body: {}, actor: ADMIN });
  assert.strictEqual(reset.status, 200, JSON.stringify(reset.json));
  const cards3 = await s.api('GET', '/api/knowledge-bases', { actor: OPERATOR });
  const demo3 = cards3.data.items.find((k) => k.id === 'kb_demo1');
  const list3 = await s.api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
  assert.strictEqual(demo3.documentCount, list3.data.total, 'reset 后必须仍一致');
  assert.ok(list3.data.total >= 9, 'reset 后种子文档仍在台账内');
});
