'use strict';

/**
 * 错误码表：内部码 → HTTP 状态 + 中文可读说明 + 下一步建议。
 * 设计依据：design.md §5.2（错误码 → HTTP 映射，服务端唯一映射点）。
 *
 * 注意：上游鉴权失败（WeKnora 401/403）映射为 502，与本地身份 401/403 区分（design.md SD-01）。
 */
const CODES = {
  E_IDENTITY_REQUIRED: {
    http: 401,
    message: '缺少操作人身份或角色不合法',
    hint: '请在顶栏填写操作人姓名（1–40 字符）并选择角色后重试',
  },
  E_ROLE_FORBIDDEN: {
    http: 403,
    message: '当前角色无权执行该操作',
    hint: '请切换为具备权限的角色（审核需 Reviewer/Admin，入库与配置需 Admin）',
  },
  E_VALIDATION: {
    http: 400,
    message: '提交的参数不合法',
    hint: '请按提示修正后重试',
  },
  E_NOTE_REQUIRED: {
    http: 400,
    message: '退回或拒绝必须填写说明',
    hint: '请填写不少于 10 个字的说明，以便复核',
  },
  E_NOT_FOUND: {
    http: 404,
    message: '找不到该对象',
    hint: '请返回列表刷新后重试',
  },
  E_DUPLICATE_DOCUMENT: {
    http: 409,
    message: '该文档已存在',
    hint: '请跳到已存在的文档，避免重复入库',
  },
  E_INVALID_TRANSITION: {
    http: 409,
    message: '当前状态不允许该操作',
    hint: '请刷新详情，按页面给出的下一步操作继续',
  },
  E_REVIEW_CLAIMED: {
    http: 409,
    message: '该文档已被其他审核人领取',
    hint: '当前为只读；请等待对方释放或提交结论，Admin 可强制释放',
  },
  E_PAYLOAD_TOO_LARGE: {
    http: 413,
    message: '内容超过允许的大小',
    hint: '请压缩或拆分后重试',
  },
  E_BLOCKERS_PRESENT: {
    http: 422,
    message: '存在阻断项，不能通过',
    hint: '请退回或重新分析后再提交；阻断项必须先在源文档层面修复',
  },
  E_COVERAGE_TOO_LOW: {
    http: 422,
    message: '分析覆盖率不足，不能通过',
    hint: '请点击“重新分析”补拉分块后再审核，或退回',
  },
  E_PARSE_NOT_COMPLETED: {
    http: 422,
    message: '远端尚未解析完成',
    hint: '请等待解析完成（或重试解析）后再操作',
  },
  E_NO_INGEST_TARGET: {
    http: 422,
    message: '没有合法的入库目标库',
    hint: '请联系管理员在知识库设置中配置正式库（需与源库同类型、同 embedding 模型）',
  },
  E_AUDIT_UNAVAILABLE: {
    http: 500,
    message: '审计写入失败，操作已拒绝',
    hint: '请检查数据目录磁盘空间与权限后重试（无痕不动作）',
  },
  E_INTERNAL: {
    http: 500,
    message: '服务内部错误',
    hint: '请重试；若持续出现请查看服务端日志',
  },
  E_NETWORK: {
    http: 502,
    message: '无法连接到 WeKnora 实例',
    hint: '请检查地址与网络；内网实例需本机可达',
  },
  E_CONTRACT_INVALID: {
    http: 502,
    message: 'WeKnora 返回的数据结构不符合预期',
    hint: '请确认实例版本与 Swagger 一致；缺失关键字段时本系统不会伪造结果',
  },
  E_UPSTREAM_5XX: {
    http: 502,
    message: 'WeKnora 实例内部错误',
    hint: '请稍后重试，或联系实例管理员',
  },
  E_NOT_CONFIGURED: {
    http: 503,
    message: '尚未配置 WeKnora 连接',
    hint: '请先在“连接 WeKnora”页面填写实例地址与 API Key，或切换到演示模式',
  },
  E_CAPABILITY_UNSUPPORTED: {
    http: 503,
    message: '该 WeKnora 实例/版本不支持此能力',
    hint: '请在连接页查看能力诊断；本系统不会用空结果伪装成功',
  },
  E_AUTH_401: {
    http: 502,
    message: 'WeKnora 拒绝了当前 API Key（401）',
    hint: 'API Key 无效或已失效：请在 WeKnora 空间设置中重新获取后粘贴',
  },
  E_FORBIDDEN_403: {
    http: 502,
    message: '该 API Key 无权访问目标知识库（403）',
    hint: '请确认 Key 的空间范围与知识库权限',
  },
  E_NOT_FOUND_404: {
    http: 404,
    message: 'WeKnora 中找不到该对象',
    hint: '该对象可能已被删除，请刷新列表',
  },
  E_RATE_LIMIT_429: {
    http: 429,
    message: 'WeKnora 请求过于频繁（429）',
    hint: '系统会自动退避，请稍后重试',
  },
  E_TIMEOUT: {
    http: 504,
    message: 'WeKnora 请求超时',
    hint: '实例无响应：确认服务已启动；提交结果可能已成功，请刷新列表确认',
  },
  E_MOCK_ONLY: {
    http: 400,
    message: '该操作的接口仅在演示模式可用',
    hint: '请切换到演示模式，或使用真实实例的对应操作',
  },
  E_METHOD_NOT_ALLOWED: {
    http: 405,
    message: '该接口不支持此 HTTP 方法',
    hint: '请使用文档中声明的方法（审计记录为 append-only，仅支持查询）',
  },
};

class AppError extends Error {
  constructor(code, overrides = {}) {
    const def = CODES[code] || CODES.E_INTERNAL;
    super(overrides.message || def.message);
    this.name = 'AppError';
    this.code = CODES[code] ? code : 'E_INTERNAL';
    this.http = overrides.http || def.http;
    this.hint = overrides.hint !== undefined ? overrides.hint : def.hint;
    this.detail = overrides.detail || {};
    this.domainGuard = Boolean(overrides.domainGuard);
    this.denied = overrides.denied !== undefined ? overrides.denied : (this.http === 401 || this.http === 403);
  }

  toJSON() {
    return { code: this.code, message: this.message, hint: this.hint, detail: this.detail };
  }
}

function isAppError(e) {
  return Boolean(e && e.name === 'AppError' && typeof e.code === 'string');
}

/** 把任意异常归一为 AppError（未预期异常不泄露内部细节；已知内部码保留原码，M-3）。 */
function normalizeError(e) {
  if (isAppError(e)) return e;
  if (e && typeof e.code === 'string' && CODES[e.code]) {
    return new AppError(e.code, { detail: { reason: String(e.message || '').slice(0, 200) } });
  }
  const err = new AppError('E_INTERNAL', { detail: { reason: String((e && e.message) || e).slice(0, 200) } });
  return err;
}

module.exports = { CODES, AppError, isAppError, normalizeError };
