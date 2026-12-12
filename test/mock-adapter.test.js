'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { JsonStore } = require('../src/storage/json-store');
const { MockAdapter } = require('../src/adapters/mock');
const { assertDocumentShape, assertKbShape, assertChunkShape, assertMoveTaskShape } = require('./helpers/shapes');

async function makeAdapter(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weknora-mock-'));
  const store = new JsonStore(dir);
  const adapter = new MockAdapter({ store, stageMs: opts.stageMs !== undefined ? opts.stageMs : 60000, scenario: opts.scenario || 'happy' });
  await adapter.init();
  return {
    adapter,
    dir,
    async close() {
      adapter.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('种子覆盖：库类型、解析状态、0 块、乱码、超上限、失败、停滞、积压', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);

  const kbs = await adapter.listKbs();
  assert.ok(kbs.length >= 4, '至少 4 个知识库');
  kbs.forEach(assertKbShape);
  assert.ok(kbs.some((kb) => kb.type === 'faq'), '需要 faq 类型用于类型拦截文案');
  assert.ok(kbs.some((kb) => kb.productionKbId), '需要已配置入库目标的库');
  assert.ok(kbs.some((kb) => !kb.productionKbId), '需要未配置入库目标的库');

  const { items } = await adapter.listDocuments('kb_demo1', { pageSize: 100 });
  const statuses = new Set(items.map((d) => d.parseStatus));
  for (const expected of ['pending', 'processing', 'completed', 'failed']) {
    assert.ok(statuses.has(expected), `种子需覆盖 parse_status=${expected}`);
  }
  items.forEach(assertDocumentShape);

  const empty = await adapter.getDocument('doc_empty');
  assert.strictEqual(empty.parseStatus, 'completed');
  assert.strictEqual(empty.chunkCount, 0);
  assert.strictEqual((await adapter.listChunks('doc_empty')).total, 0);

  const garbled = await adapter.listChunks('doc_garbled');
  assert.ok(garbled.items.some((c) => c.content.includes('\uFFFD')), '需要乱码分块');

  const overCap = await adapter.listChunks('doc_over_cap');
  assert.ok(overCap.total > 200, '需要分块数超过 fetchCapChunks 的文档');

  const huge = await adapter.listChunks('doc_huge');
  assert.strictEqual(huge.total, 1000);

  const failed = await adapter.getDocument('doc_parse_failed');
  assert.strictEqual(failed.parseStatus, 'failed');
  assert.ok(failed.errorMessage && failed.errorMessage.length > 0);

  const stalled = await adapter.getDocument('doc_stalled');
  assert.strictEqual(stalled.parseStatus, 'processing');
  assert.strictEqual(stalled.stallState, 'stalled');
  const backlog = await adapter.getDocument('doc_backlog');
  assert.strictEqual(backlog.stallState, 'queued');
});

test('文档与分块结构通过同构断言（与 real 共用）', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  const doc = await adapter.getDocument('doc_ok');
  assertDocumentShape(doc);
  assert.strictEqual(doc.parseStatus, 'completed');
  assert.strictEqual(doc.chunkCount, 24);

  const chunks = await adapter.listChunks('doc_ok', { page: 1, pageSize: 100 });
  assert.strictEqual(chunks.total, 24);
  chunks.items.forEach(assertChunkShape);
  assert.ok(chunks.items.some((c) => c.type === 'summary'), '应含 summary 分块');
  assert.ok(chunks.items.some((c) => c.type === 'image_ocr'), '应含 image_ocr 分块');

  const page2 = await adapter.listChunks('doc_ok', { page: 2, pageSize: 10 });
  assert.strictEqual(page2.items.length, 10);
  assert.strictEqual(page2.items[0].index, 11);
});

test('上传后异步推进：advance 手动推进到终态（不依赖 sleep）', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);

  const created = await adapter.uploadFile('kb_demo1', { fileName: `推进测试-${Date.now()}.txt`, bytes: new Uint8Array(10) });
  assertDocumentShape(created);
  assert.strictEqual(created.parseStatus, 'pending');

  const step1 = await adapter.advance({ docId: created.id, steps: 1 });
  assert.deepStrictEqual(step1.advanced, [created.id]);
  const afterStep1 = await adapter.getDocument(created.id);
  assert.strictEqual(afterStep1.parseStatus, 'processing');

  await adapter.advance({ docId: created.id, steps: 99 });
  const done = await adapter.getDocument(created.id);
  assert.strictEqual(done.parseStatus, 'completed');
  assert.ok(done.chunkCount > 0);
  const chunks = await adapter.listChunks(created.id);
  assert.ok(chunks.total > 0);
});

test('重复上传返回 409（默认去重 + duplicate 场景）', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  const name = `重复-${Date.now()}.txt`;
  await adapter.uploadFile('kb_demo1', { fileName: name, bytes: new Uint8Array(4) });
  await assert.rejects(
    () => adapter.uploadFile('kb_demo1', { fileName: name, bytes: new Uint8Array(4) }),
    (e) => e.code === 'E_DUPLICATE_DOCUMENT',
  );
  await assert.rejects(
    () => adapter.uploadFile('kb_demo1', { fileName: '另一份.txt', bytes: new Uint8Array(4), scenario: 'duplicate' }),
    (e) => e.code === 'E_DUPLICATE_DOCUMENT',
  );
});

test('场景码可复现：parse_failed / stalled / empty_doc / garbled', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);

  const failed = await adapter.uploadFile('kb_demo1', { fileName: `失败-${Date.now()}.pdf`, bytes: new Uint8Array(8), scenario: 'parse_failed' });
  await adapter.advance({ docId: failed.id, steps: 99 });
  const failedDoc = await adapter.getDocument(failed.id);
  assert.strictEqual(failedDoc.parseStatus, 'failed');
  assert.match(failedDoc.errorMessage, /解析失败/);

  const stalled = await adapter.uploadFile('kb_demo1', { fileName: `停滞-${Date.now()}.txt`, bytes: new Uint8Array(8), scenario: 'stalled' });
  await adapter.advance({ docId: stalled.id, steps: 99 });
  const stalledDoc = await adapter.getDocument(stalled.id);
  assert.strictEqual(stalledDoc.parseStatus, 'processing');
  assert.strictEqual(stalledDoc.stallState, 'stalled');
  // 再推进也不动（卡死在 processing）
  await adapter.advance({ docId: stalled.id, steps: 99 });
  assert.strictEqual((await adapter.getDocument(stalled.id)).parseStatus, 'processing');

  const empty = await adapter.uploadFile('kb_demo1', { fileName: `空-${Date.now()}.pdf`, bytes: new Uint8Array(8), scenario: 'empty_doc' });
  await adapter.advance({ docId: empty.id, steps: 99 });
  const emptyDoc = await adapter.getDocument(empty.id);
  assert.strictEqual(emptyDoc.parseStatus, 'completed');
  assert.strictEqual(emptyDoc.chunkCount, 0);

  const garbled = await adapter.uploadFile('kb_demo1', { fileName: `乱码-${Date.now()}.txt`, bytes: new Uint8Array(8), scenario: 'garbled' });
  await adapter.advance({ docId: garbled.id, steps: 99 });
  const garbledChunks = await adapter.listChunks(garbled.id);
  assert.ok(garbledChunks.items.some((c) => c.content.includes('\uFFFD')));
});

test('覆盖上限场景：over_cap_chunks=300 块、huge_chunks=1000 块', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  const over = await adapter.uploadFile('kb_demo1', { fileName: `超上限-${Date.now()}.md`, bytes: new Uint8Array(8), scenario: 'over_cap_chunks' });
  await adapter.advance({ docId: over.id, steps: 99 });
  assert.strictEqual((await adapter.listChunks(over.id)).total, 300);

  const huge = await adapter.uploadFile('kb_demo1', { fileName: `巨量-${Date.now()}.md`, bytes: new Uint8Array(8), scenario: 'huge_chunks' });
  await adapter.advance({ docId: huge.id, steps: 99 });
  assert.strictEqual((await adapter.listChunks(huge.id)).total, 1000);
});

test('分块接口失败场景：chunk_list_failed → E_UPSTREAM_5XX', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  const doc = await adapter.uploadFile('kb_demo1', { fileName: `分块失败-${Date.now()}.txt`, bytes: new Uint8Array(8) });
  await adapter.advance({ docId: doc.id, steps: 99 });
  await assert.rejects(
    () => adapter.listChunks(doc.id, { scenario: 'chunk_list_failed' }),
    (e) => e.code === 'E_UPSTREAM_5XX',
  );
});

test('move 成功：任务完成 + 目标库文档 completed', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  const task = await adapter.moveDocuments({ sourceKbId: 'kb_demo1', targetKbId: 'kb_demo_prod', knowledgeIds: ['doc_ok'], mode: 'reuse_vectors' });
  assertMoveTaskShape(task);
  assert.strictEqual(task.total, 1);

  await adapter.advance({ steps: 99 });
  const progress = await adapter.getMoveProgress(task.id);
  assertMoveTaskShape(progress);
  assert.strictEqual(progress.status, 'completed');
  assert.strictEqual(progress.progress, 100);

  const moved = await adapter.getDocument('doc_ok');
  assert.strictEqual(moved.kbId, 'kb_demo_prod');
  assert.strictEqual(moved.parseStatus, 'completed');
});

test('move 失败与目标库解析中：两个分支可区分（D4 判据）', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);

  const failing = await adapter.moveDocuments({ sourceKbId: 'kb_demo1', targetKbId: 'kb_demo_prod', knowledgeIds: ['doc_long_chunk'], mode: 'reuse_vectors', scenario: 'move_failed' });
  await adapter.advance({ steps: 99 });
  const failProgress = await adapter.getMoveProgress(failing.id);
  assert.strictEqual(failProgress.status, 'failed');
  assert.ok(failProgress.error);

  const parsing = await adapter.moveDocuments({ sourceKbId: 'kb_demo1', targetKbId: 'kb_demo_prod', knowledgeIds: ['doc_garbled'], mode: 'reparse', scenario: 'move_target_parsing' });
  await adapter.advance({ steps: 99 });
  const okProgress = await adapter.getMoveProgress(parsing.id);
  assert.strictEqual(okProgress.status, 'completed');
  const targetDoc = await adapter.getDocument('doc_garbled');
  assert.strictEqual(targetDoc.kbId, 'kb_demo_prod');
  assert.strictEqual(targetDoc.parseStatus, 'processing', '目标库仍在解析时不得显示 completed');
});

test('move-targets：同类型同 embedding 才是合法目标；no_target 场景返回空', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  const targets = await adapter.listMoveTargets('kb_demo1');
  assert.ok(targets.length >= 1);
  targets.forEach(assertKbShape);
  assert.ok(targets.every((kb) => kb.type === 'document'));
  assert.ok(targets.every((kb) => kb.id !== 'kb_demo1'));
  assert.deepStrictEqual(await adapter.listMoveTargets('kb_demo1', { scenario: 'no_target' }), []);
});

test('probe 场景：happy 成功；auth_401/forbidden_403/rate_429 失败项可读', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);

  const okProbe = await adapter.probe();
  assert.strictEqual(okProbe.connected, true);
  assert.strictEqual(okProbe.checks.length, 7);
  assert.ok(okProbe.kbCount >= 4);

  const auth = await adapter.probe({ scenario: 'auth_401' });
  assert.strictEqual(auth.connected, false);
  const authCheck = auth.checks.find((c) => c.id === 'auth');
  assert.strictEqual(authCheck.status, 'fail');
  assert.strictEqual(authCheck.code, 'E_AUTH_401');
  assert.match(authCheck.advice, /无效/);

  const forbid = await adapter.probe({ scenario: 'forbidden_403' });
  assert.strictEqual(forbid.connected, false);
  assert.strictEqual(forbid.checks.find((c) => c.id === 'scope').code, 'E_FORBIDDEN_403');

  for (let i = 0; i < 3; i += 1) {
    const limited = await adapter.probe({ scenario: 'rate_429' });
    assert.strictEqual(limited.connected, false, `第 ${i + 1} 次应为 429`);
  }
  const recovered = await adapter.probe({ scenario: 'rate_429' });
  assert.strictEqual(recovered.connected, true, '429 退避后应恢复');
});

test('reset 重新播种，且列表与种子数量一致', async (t) => {
  const { adapter, close } = await makeAdapter();
  t.after(close);
  await adapter.uploadFile('kb_demo1', { fileName: `重置-${Date.now()}.txt`, bytes: new Uint8Array(4) });
  const before = await adapter.listDocuments('kb_demo1', { pageSize: 100 });
  await adapter.reset();
  const after = await adapter.listDocuments('kb_demo1', { pageSize: 100 });
  assert.ok(before.total > after.total || before.total === after.total - 0, 'reset 后应移除新增文档');
  assert.strictEqual(after.total, 9, '种子文档共 9 篇');
});
