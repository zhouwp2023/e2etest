'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { analyze, normalizeContent, textMetrics, ANALYZER_VERSION } = require('../src/domain/analysis');

const LIMITS = { fetchCapChunks: 200, riskCapCoverage: 80, approveCoverageMin: 50 };

function chunk(index, content, type = 'text', extra = {}) {
  return {
    id: `ch_${index}`,
    index,
    type,
    content,
    isEnabled: extra.isEnabled !== undefined ? extra.isEnabled : true,
    indexStatus: extra.indexStatus || 'ready',
  };
}

function mkChunks(n, type = 'text') {
  return Array.from({ length: n }, (_, i) => chunk(i + 1, `第 ${i + 1} 段：正常中文内容，用于覆盖统计。${type === 'summary' ? '摘要。' : ''}`, type));
}

test('R1：completed 且 0 块 → blocker + 风险 high', () => {
  const snap = analyze({
    docId: 'doc_1',
    knowledgeId: 'kn_1',
    remote: { parseStatus: 'completed' },
    chunks: [],
    total: 0,
    fetched: 0,
    limits: LIMITS,
    analyzedAt: '2026-12-12T00:00:00.000Z',
  });
  const r1 = snap.findings.find((f) => f.ruleId === 'R1');
  assert.ok(r1, '必须产生 R1');
  assert.strictEqual(r1.severity, 'blocker');
  assert.strictEqual(snap.risk, 'high');
  assert.strictEqual(snap.blockers, 1);
  assert.deepStrictEqual(snap.coverage, { fetched: 0, total: 0, ratio: 0 });
});

test('R6：含替换符/控制字符 → blocker，证据含 chunkId 与 ≤80 字段落', () => {
  const chunks = [
    chunk(1, '正常内容，可以检索。'),
    chunk(2, `����Æ· ½Ó¿Ú ${'\u0001\u0002'} ${'�'.repeat(4)} 残留乱码`),
  ];
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks, total: 2, fetched: 2, limits: LIMITS, analyzedAt: 'x' });
  const r6 = snap.findings.find((f) => f.ruleId === 'R6');
  assert.ok(r6);
  assert.strictEqual(r6.severity, 'blocker');
  assert.ok(r6.evidence.samples.length >= 1);
  assert.strictEqual(r6.evidence.samples[0].chunkId, 'ch_2');
  assert.ok(r6.evidence.samples[0].sample.length <= 80);
  assert.ok(r6.chunkRef && r6.chunkRef.id === 'ch_2');
  assert.strictEqual(snap.risk, 'high');
});

test('R6：纯英文长文本不误判（目标字符集包含 ASCII）', () => {
  const snaps = analyze({
    remote: { parseStatus: 'completed' },
    chunks: [chunk(1, 'The quick brown fox jumps over the lazy dog. '.repeat(4))],
    total: 1,
    fetched: 1,
    limits: LIMITS,
    analyzedAt: 'x',
  });
  assert.strictEqual(snaps.findings.find((f) => f.ruleId === 'R6'), undefined);
});

test('R3：单块超过 2000 字符 → warning，阈值可参数化', () => {
  const chunks = [chunk(1, '长'.repeat(2600)), chunk(2, '短内容')];
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks, total: 2, fetched: 2, limits: LIMITS, analyzedAt: 'x' });
  const r3 = snap.findings.find((f) => f.ruleId === 'R3');
  assert.ok(r3);
  assert.strictEqual(r3.severity, 'warning');
  assert.strictEqual(r3.evidence.length, 2600);

  const strict = analyze({
    remote: { parseStatus: 'completed' },
    chunks: [chunk(1, 'x'.repeat(150))],
    total: 1,
    fetched: 1,
    limits: { ...LIMITS, maxChunkChars: 100 },
    analyzedAt: 'x',
  });
  assert.ok(strict.findings.some((f) => f.ruleId === 'R3'), '阈值改为 100 后应触发 R3');
});

test('R5：归一化去重后重复占比 > 20% → warning', () => {
  const chunks = [];
  for (let i = 0; i < 6; i += 1) chunks.push(chunk(i + 1, '  重复的内容 Abc  '));
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks, total: 6, fetched: 6, limits: LIMITS, analyzedAt: 'x' });
  const r5 = snap.findings.find((f) => f.ruleId === 'R5');
  assert.ok(r5, '应触发 R5');
  assert.strictEqual(r5.severity, 'warning');
  assert.ok(r5.evidence.sampleChunkIds.length >= 1);
  assert.ok(snap.stats.dupRatio > 0.2);
});

test('R9/R10：无 summary、image_ocr 空内容 → info', () => {
  const chunks = [chunk(1, '文本块'), chunk(2, '', 'image_ocr')];
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks, total: 2, fetched: 2, limits: LIMITS, analyzedAt: 'x' });
  assert.ok(snap.findings.some((f) => f.ruleId === 'R9' && f.severity === 'info'));
  const r10 = snap.findings.find((f) => f.ruleId === 'R10');
  assert.ok(r10);
  assert.deepStrictEqual(r10.evidence.chunkIds, ['ch_2']);
  assert.strictEqual(snap.risk, 'low', '只有 info 时风险为 low');
});

test('覆盖率：total 300 / 上限 200 → ratio 0.6667 且风险封顶 medium', () => {
  const chunks = mkChunks(200);
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks, total: 300, fetched: 200, limits: LIMITS, analyzedAt: 'x' });
  assert.deepStrictEqual(snap.coverage, { fetched: 200, total: 300, ratio: 0.6667 });
  assert.strictEqual(snap.risk, 'medium', '覆盖率 < 80% 时不得为 low');
  assert.strictEqual(snap.findings.filter((f) => f.severity === 'warning').length, 0);
});

test('覆盖率：ratio < approveCoverageMin 时仍产出快照，供上层停留 analyzing', () => {
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks: mkChunks(200), total: 1000, fetched: 200, limits: LIMITS, analyzedAt: 'x' });
  assert.deepStrictEqual(snap.coverage, { fetched: 200, total: 1000, ratio: 0.2 });
  assert.ok(snap.coverage.ratio * 100 < LIMITS.approveCoverageMin);
});

test('确定性：同一输入两次分析结果完全一致（analyzedAt 除外）', () => {
  const chunks = [
    chunk(1, '第一段正常内容。'),
    chunk(2, '第一段正常内容。'),
    chunk(3, `${'长'.repeat(2100)}`),
    chunk(4, '', 'image_ocr'),
    chunk(5, '乱码 � 样本'),
  ];
  const input = { docId: 'doc_x', knowledgeId: 'kn_x', remote: { parseStatus: 'completed' }, chunks, total: 5, fetched: 5, limits: LIMITS };
  const a = analyze({ ...input, analyzedAt: '2026-12-12T00:00:00.000Z' });
  const b = analyze({ ...input, analyzedAt: '2026-12-13T11:22:33.000Z' });
  const strip = (s) => ({ ...s, analyzedAt: null });
  assert.deepStrictEqual(strip(a), strip(b));
  assert.strictEqual(a.analyzerVersion, ANALYZER_VERSION);
});

test('规则顺序固定：R1 → R6 → R3 → R5 → R9 → R10', () => {
  const chunks = [chunk(1, '乱码 � 内容'), chunk(2, '长'.repeat(2100)), chunk(3, '乱码2 �')];
  const snap = analyze({ remote: { parseStatus: 'completed' }, chunks, total: 3, fetched: 3, limits: LIMITS, analyzedAt: 'x' });
  const order = snap.findings.map((f) => f.ruleId);
  const expected = ['R6', 'R3', 'R9'].filter((r) => order.includes(r));
  assert.deepStrictEqual(order.slice(0, expected.length), expected);
});

test('归一化与字符统计口径固定', () => {
  assert.strictEqual(normalizeContent('  ＡＢＣ   def  '), 'abc def');
  const metrics = textMetrics('正常 text\t\n');
  assert.strictEqual(metrics.length, 9);
  assert.ok(metrics.ctrlRatio === 0);
  assert.ok(metrics.foreignRatio === 0);
  assert.strictEqual(textMetrics('\u0001').ctrlRatio, 1);
  assert.strictEqual(textMetrics('�').hasReplacement, true);
});
