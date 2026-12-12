'use strict';

const test = require('node:test');
const assert = require('node:assert');

const state = require('../src/domain/state');

const LIMITS = { fetchCapChunks: 200, riskCapCoverage: 80, approveCoverageMin: 50 };

function ctxFor(event, to) {
  const key = `${event}→${to}`;
  const map = {
    'refresh→parsing': { remote: { parseStatus: 'processing' } },
    'refresh→analyzing': { remote: { parseStatus: 'completed' } },
    'refresh→parse_failed': { remote: { parseStatus: 'failed' } },
    'retry:parse→parsing': {},
    'analysis:done→awaiting_review': { analysis: { coverage: { ratio: 1 } } },
    'analysis:fail→analyzing': {},
    'reanalyze→analyzing': {},
    'approve→approved': {},
    'return→returned': {},
    'reject→rejected': {},
    'resubmit→awaiting_review': { analysis: { coverage: { ratio: 0.9 } } },
    'ingest→ingesting': {},
    'poll→confirmed': { task: { status: 'completed' }, targetParsed: true },
    'poll→ingesting': { task: { status: 'completed' }, targetParsed: false },
    'poll→ingest_failed': { task: { status: 'failed' } },
  };
  assert.ok(map[key], `缺少 ${key} 的测试上下文`);
  return { ...map[key], limits: LIMITS };
}

test('迁移表共 22 条边，且每条边都能被 resolve() 命中（逐边验证）', () => {
  assert.strictEqual(state.LEGAL_EDGES.length, 22, '合法迁移边数量必须为 22');
  for (const edge of state.LEGAL_EDGES) {
    const rule = state.resolve(edge.from, edge.event, ctxFor(edge.event, edge.to));
    assert.ok(rule, `${edge.from} --${edge.event}--> ${edge.to} 未被命中`);
    assert.strictEqual(rule.to, edge.to, `${edge.from} --${edge.event}--> 解析到 ${rule.to}，期望 ${edge.to}`);
  }
});

test('cancelled 归入 parse_failed（C-10）', () => {
  const rule = state.resolve('parsing', 'refresh', { remote: { parseStatus: 'cancelled' }, limits: LIMITS });
  assert.ok(rule);
  assert.strictEqual(rule.to, 'parse_failed');
});

test('非法迁移一律不可解析（含 8 类典型非法跳转）', () => {
  const permissive = { remote: { parseStatus: 'completed' }, analysis: { coverage: { ratio: 1 } }, task: { status: 'completed' }, targetParsed: true, limits: LIMITS };
  const illegal = [
    ['awaiting_review', 'poll'], // 跳过入库直接 confirmed
    ['awaiting_review', 'ingest'], // 待审核不能直接入库
    ['uploaded', 'approve'], // 跳过解析/分析直接通过
    ['uploaded', 'analysis:done'],
    ['approved', 'poll'], // 跳过入库提交
    ['parse_failed', 'approve'], // 解析失败不能通过
    ['ingesting', 'ingest'], // 入库中重复提交
    ['returned', 'approve'], // 已退回必须先重新提交
    ['rejected', 'approve'],
  ];
  for (const [from, event] of illegal) {
    assert.strictEqual(state.resolve(from, event, permissive), null, `${from} + ${event} 应非法`);
  }
  for (const event of ['refresh', 'retry:parse', 'analysis:done', 'approve', 'return', 'reject', 'ingest', 'poll', 'reanalyze', 'resubmit']) {
    assert.strictEqual(state.resolve('rejected', event, permissive), null, `rejected 终态不接受 ${event}`);
    assert.strictEqual(state.resolve('confirmed', event, permissive), null, `confirmed 终态不接受 ${event}`);
  }
});

test('覆盖率守卫：低于 approveCoverageMin 不停留到待审核', () => {
  const rule = state.resolve('analyzing', 'analysis:done', { analysis: { coverage: { ratio: 0.4 } }, limits: LIMITS });
  assert.strictEqual(rule, null, '覆盖率 40% 不应推进到 awaiting_review');
  const ok = state.resolve('analyzing', 'analysis:done', { analysis: { coverage: { ratio: 0.5 } }, limits: LIMITS });
  assert.ok(ok, '覆盖率 50% 恰好达标应允许');
});

test('allowedActions：无阻断项时 reviewer 可见通过/退回/拒绝/重新分析', () => {
  const doc = {
    state: 'awaiting_review',
    remote: { parseStatus: 'completed' },
    analysis: { blockers: 0, blockerRules: [], coverage: { ratio: 1 } },
  };
  const actions = state.allowedActions(doc, { role: 'reviewer', limits: LIMITS });
  const keys = actions.map((a) => a.action);
  assert.deepStrictEqual(keys.sort(), ['approve', 'reanalyze', 'reject', 'return']);
  assert.strictEqual(actions.find((a) => a.action === 'approve').enabled, true);
});

test('allowedActions：有 R6 阻断项时通过被禁用并给出原因码', () => {
  const doc = {
    state: 'awaiting_review',
    remote: { parseStatus: 'completed' },
    analysis: { blockers: 1, blockerRules: ['R6'], coverage: { ratio: 1 } },
  };
  const approve = state.allowedActions(doc, { role: 'admin', limits: LIMITS }).find((a) => a.action === 'approve');
  assert.strictEqual(approve.enabled, false);
  assert.strictEqual(approve.reasonCode, 'E_BLOCKERS_PRESENT');
  assert.match(approve.reason, /R6/);
});

test('allowedActions：覆盖率不足时通过被禁用（E_COVERAGE_TOO_LOW）', () => {
  const doc = {
    state: 'awaiting_review',
    remote: { parseStatus: 'completed' },
    analysis: { blockers: 0, blockerRules: [], coverage: { ratio: 0.3 } },
  };
  const approve = state.allowedActions(doc, { role: 'reviewer', limits: LIMITS }).find((a) => a.action === 'approve');
  assert.strictEqual(approve.enabled, false);
  assert.strictEqual(approve.reasonCode, 'E_COVERAGE_TOO_LOW');
});

test('allowedActions：operator 不出现审核动作；入库仅 admin 且受目标校验影响', () => {
  const awaiting = {
    state: 'awaiting_review',
    remote: { parseStatus: 'completed' },
    analysis: { blockers: 0, blockerRules: [], coverage: { ratio: 1 } },
  };
  assert.deepStrictEqual(state.allowedActions(awaiting, { role: 'operator', limits: LIMITS }), []);

  const approved = { state: 'approved', remote: { parseStatus: 'completed' }, analysis: { blockers: 0, coverage: { ratio: 1 } } };
  assert.strictEqual(state.allowedActions(approved, { role: 'reviewer', limits: LIMITS }).length, 0);
  const adminActions = state.allowedActions(approved, { role: 'admin', limits: LIMITS });
  assert.strictEqual(adminActions.find((a) => a.action === 'ingest').enabled, true);

  const blocked = state.allowedActions(approved, { role: 'admin', limits: LIMITS, targetError: '未配置正式库' });
  const ingest = blocked.find((a) => a.action === 'ingest');
  assert.strictEqual(ingest.enabled, false);
  assert.strictEqual(ingest.reasonCode, 'E_NO_INGEST_TARGET');
});

test('状态中文标签完整（11 态）', () => {
  assert.strictEqual(state.STATES.length, 11);
  for (const s of state.STATES) {
    assert.ok(state.stateLabel(s) && state.stateLabel(s) !== '状态未知', `${s} 缺少中文标签`);
  }
});
