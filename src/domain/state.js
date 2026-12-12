'use strict';

const { AppError } = require('./errors');

/**
 * L2 审核层状态机（design.md §6，requirement.md §7）。
 * 单一数据源：迁移表 + 守卫 + allowedActions。业务层不得另写分支。
 */

const STATE_LABELS = {
  uploaded: '已提交待解析',
  parsing: '解析中',
  parse_failed: '解析失败',
  analyzing: '分析中',
  awaiting_review: '待审核',
  returned: '已退回',
  approved: '已通过待入库',
  rejected: '已拒绝',
  ingesting: '入库中',
  ingest_failed: '入库失败',
  confirmed: '已入库',
};

const PARSE_LABELS = {
  pending: '排队中',
  processing: '解析中',
  finalizing: '收尾中',
  completed: '解析完成',
  failed: '解析失败',
  cancelled: '已取消',
  deleting: '删除中',
};

const STATES = Object.keys(STATE_LABELS);
const TERMINAL_STATES = ['rejected', 'confirmed'];
const ACTIVE_PARSE = ['pending', 'processing', 'finalizing'];
const FAIL_PARSE = ['failed', 'cancelled'];

const ALL_ROLES = ['operator', 'reviewer', 'admin'];
const REVIEW_ROLES = ['reviewer', 'admin'];
const ADMIN_ROLES = ['admin'];

function isActiveParse(status) {
  return ACTIVE_PARSE.includes(status);
}

function isFailParse(status) {
  return FAIL_PARSE.includes(status);
}

/**
 * 迁移表：controller 用 resolve() 求值；测试逐边驱动。
 * when(ctx) 返回布尔；ctx = { doc, remote, analysis, limits, task }
 */
const TRANSITIONS = [
  { from: ['uploaded', 'parsing'], event: 'refresh', to: 'parsing', when: (c) => isActiveParse(c.remote.parseStatus) },
  { from: ['uploaded', 'parsing'], event: 'refresh', to: 'analyzing', when: (c) => c.remote.parseStatus === 'completed' },
  { from: ['uploaded', 'parsing'], event: 'refresh', to: 'parse_failed', when: (c) => isFailParse(c.remote.parseStatus) },

  { from: ['parse_failed'], event: 'retry:parse', to: 'parsing', when: () => true },

  { from: ['analyzing'], event: 'analysis:done', to: 'awaiting_review', when: (c) => coveragePercent(c) >= c.limits.approveCoverageMin },
  { from: ['analyzing'], event: 'analysis:fail', to: 'analyzing', when: () => true },
  { from: ['analyzing'], event: 'reanalyze', to: 'analyzing', when: () => true },
  // B-1：分析已产出（partial/failed/done）即允许人工结论；approve 仍无出口（覆盖率守卫不动，D2）
  { from: ['analyzing'], event: 'return', to: 'returned', when: (c) => analysisProduced(c) },
  { from: ['analyzing'], event: 'reject', to: 'rejected', when: (c) => analysisProduced(c) },

  { from: ['awaiting_review'], event: 'reanalyze', to: 'analyzing', when: () => true },
  { from: ['awaiting_review'], event: 'approve', to: 'approved', when: () => true },
  { from: ['awaiting_review'], event: 'return', to: 'returned', when: () => true },
  { from: ['awaiting_review'], event: 'reject', to: 'rejected', when: () => true },

  { from: ['returned'], event: 'reanalyze', to: 'analyzing', when: () => true },
  { from: ['returned'], event: 'resubmit', to: 'awaiting_review', when: (c) => Boolean(c.analysis) && coveragePercent(c) >= c.limits.approveCoverageMin },
  { from: ['returned'], event: 'reject', to: 'rejected', when: () => true },

  { from: ['approved'], event: 'ingest', to: 'ingesting', when: () => true },

  { from: ['ingesting'], event: 'poll', to: 'confirmed', when: (c) => c.task && c.task.status === 'completed' && c.targetParsed === true },
  { from: ['ingesting'], event: 'poll', to: 'ingesting', when: (c) => c.task && c.task.status === 'completed' && c.targetParsed === false },
  { from: ['ingesting'], event: 'poll', to: 'ingest_failed', when: (c) => c.task && c.task.status === 'failed' },

  { from: ['ingest_failed'], event: 'ingest', to: 'ingesting', when: () => true },
];

// 图便于测试与文档核对；不代表允许"目的状态"被直接设置。
const LEGAL_EDGES = TRANSITIONS.flatMap((rule) => rule.from.map((from) => ({ from, event: rule.event, to: rule.to })));

function coveragePercent(ctx) {
  const cov = (ctx.analysis && ctx.analysis.coverage) || (ctx.doc && ctx.doc.analysis && ctx.doc.analysis.coverage);
  if (!cov || !Number.isFinite(cov.ratio)) return 0;
  return Math.round(cov.ratio * 10000) / 100;
}

/** 分析是否已产出（partial / failed / done 均算「已产出」；null 表示还没跑过）。 */
function analysisProduced(ctx) {
  const analysis = (ctx && ctx.analysis) || (ctx && ctx.doc && ctx.doc.analysis);
  return Boolean(analysis && analysis.status);
}

/** 解析一次迁移事件；不修改任何状态（纯函数）。 */
function resolve(state, event, ctx = {}) {
  const fullCtx = {
    ...ctx,
    limits: ctx.limits || { approveCoverageMin: 50, riskCapCoverage: 80, fetchCapChunks: 200 },
  };
  for (const rule of TRANSITIONS) {
    if (!rule.from.includes(state)) continue;
    if (rule.event !== event) continue;
    let ok = false;
    try {
      ok = rule.when(fullCtx);
    } catch {
      ok = false;
    }
    if (ok) return rule;
  }
  return null;
}

function canTransition(state, event, ctx) {
  const rule = resolve(state, event, ctx);
  if (!rule) {
    return { ok: false, code: 'E_INVALID_TRANSITION', currentState: state, event };
  }
  return { ok: true, to: rule.to, from: state };
}

function stateLabel(state) {
  return STATE_LABELS[state] || '状态未知';
}

function parseStatusLabel(status) {
  return PARSE_LABELS[status] || '状态未知';
}

const ACTION_LABELS = {
  refresh: '刷新状态',
  reanalyze: '重新分析',
  resubmit: '重新提交审核',
  approve: '通过',
  return: '退回',
  reject: '拒绝',
  retry_parse: '重试解析',
  ingest: '确认入库',
  poll: '查看入库进度',
};

/**
 * 由 (state, role, doc) 计算候选动作；无权限的动作不出现，状态不满足的动作 enabled=false 并带原因。
 */
function allowedActions(doc, { role, limits, targetError } = {}) {
  const ctxLimits = limits || { approveCoverageMin: 50, riskCapCoverage: 80 };
  const state = doc.state;
  const out = [];
  const push = (action, enabled, extra = {}) => {
    out.push({ action, label: ACTION_LABELS[action], enabled, ...extra });
  };

  const roleOk = (roles) => roles.includes(role);

  // 刷新：解析/分析/入库中
  if (['uploaded', 'parsing', 'analyzing', 'ingesting'].includes(state)) {
    push('refresh', true);
  }

  // 重新分析
  if (state === 'analyzing' || state === 'returned') {
    push('reanalyze', true);
  } else if (state === 'awaiting_review') {
    if (roleOk(REVIEW_ROLES)) push('reanalyze', true);
  }

  // 审核结论：待审核，或「分析中但分析已产出」（B-1：低覆盖率也必须能给出结论）
  const reviewable = state === 'awaiting_review' || (state === 'analyzing' && analysisProduced({ doc }));
  if (reviewable) {
    if (roleOk(REVIEW_ROLES)) {
      const blockers = (doc.analysis && doc.analysis.blockers) || 0;
      const rules = (doc.analysis && doc.analysis.blockerRules) || [];
      const parseOk = doc.remote && doc.remote.parseStatus === 'completed';
      const cov = coveragePercent({ doc, limits: ctxLimits });
      // analyzing 时 approve 永远禁用：低覆盖率不得通过（D2），也不得绕过 awaiting_review 的进入条件
      let approveEnabled = state === 'awaiting_review';
      let reasonCode;
      let reason;
      if (!parseOk) {
        approveEnabled = false;
        reasonCode = 'E_PARSE_NOT_COMPLETED';
        reason = '远端尚未解析完成，暂时不能通过';
      } else if (blockers > 0) {
        approveEnabled = false;
        reasonCode = 'E_BLOCKERS_PRESENT';
        reason = `存在 ${blockers} 个阻断项（${rules.join('、')}），服务端将拒绝通过`;
      } else if (state === 'analyzing') {
        approveEnabled = false;
        reasonCode = 'E_COVERAGE_TOO_LOW';
        reason = `分析覆盖率 ${cov}% 低于 ${ctxLimits.approveCoverageMin}%，只能退回、拒绝或重新分析`;
      } else if (cov < ctxLimits.approveCoverageMin) {
        approveEnabled = false;
        reasonCode = 'E_COVERAGE_TOO_LOW';
        reason = `分析覆盖率 ${cov}% 低于 ${ctxLimits.approveCoverageMin}%，请先重新分析或退回`;
      }
      push('approve', approveEnabled, approveEnabled ? {} : { reasonCode, reason });
      push('return', true);
      push('reject', true);
    }
  }

  if (state === 'returned') {
    push('resubmit', true);
    if (roleOk(REVIEW_ROLES)) push('reject', true);
  }

  if (state === 'parse_failed') {
    push('retry_parse', true);
  }

  if (state === 'approved' || state === 'ingest_failed') {
    if (roleOk(ADMIN_ROLES)) {
      const enabled = !targetError;
      push('ingest', enabled, enabled ? {} : { reasonCode: 'E_NO_INGEST_TARGET', reason: targetError });
    }
  }

  if (state === 'ingesting') {
    push('poll', true);
  }

  return out;
}

/** 非法迁移统一抛出（含 currentState / allowedActions 便于 UI 渲染）。 */
function rejectTransition(doc, event, context) {
  const actions = allowedActions(doc, context);
  throw new AppError('E_INVALID_TRANSITION', {
    message: `当前状态“${stateLabel(doc.state)}”不允许执行该操作`,
    demoGuard: false,
    detail: {
      currentState: doc.state,
      event,
      allowedActions: actions.map((a) => a.action),
    },
  });
}

module.exports = {
  STATES,
  STATE_LABELS,
  PARSE_LABELS,
  TERMINAL_STATES,
  ACTIVE_PARSE,
  FAIL_PARSE,
  ALL_ROLES,
  REVIEW_ROLES,
  ADMIN_ROLES,
  TRANSITIONS,
  LEGAL_EDGES,
  ACTION_LABELS,
  isActiveParse,
  isFailParse,
  analysisProduced,
  resolve,
  canTransition,
  stateLabel,
  parseStatusLabel,
  allowedActions,
  rejectTransition,
  coveragePercent,
};
