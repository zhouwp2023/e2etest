/* 中文文案词表：集中管理，便于校对（requirement.md FR-12） */
window.COPY = {
  product: 'WeKnora 知识库构建管理后台',
  demoBadge: '演示数据',
  realBadge: '真实实例',
  watermark: '以下内容来自内置示例数据，不会写入任何真实实例。',

  roles: { operator: '知识运营', reviewer: '领域审核员', admin: '平台管理员' },

  state: {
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
  },

  parseStatus: {
    pending: '排队中',
    processing: '解析中',
    finalizing: '收尾中',
    completed: '解析完成',
    failed: '解析失败',
    cancelled: '已取消',
    deleting: '删除中',
  },

  actions: {
    refresh: '刷新状态',
    reanalyze: '重新分析',
    resubmit: '重新提交审核',
    approve: '通过',
    return: '退回',
    reject: '拒绝',
    retry_parse: '重新解析',
    ingest: '确认入库',
    poll: '查看入库进度',
  },

  ruleTitles: {
    R1: '解析结果为空',
    R3: '超长分块',
    R5: '重复分块',
    R6: '乱码/不可读',
    R9: '摘要缺失',
    R10: '多媒体块异常',
  },

  risk: { high: '高风险', medium: '中风险', low: '低风险' },

  // 审核页文案（R-07/M-5）：插值用 {name} 占位，由 app.js 的 fill() 替换；集中维护，不散落硬编码
  review: {
    coverageLow: '已分析 {fetched} / {total} 块（{pct}），低于 {min}%：只能退回、拒绝或重新分析。',
    analysisFailed: '分析失败（{code}）：可重新分析，或直接退回/拒绝。',
    analysisRunning: '正在分析，稍后自动刷新。',
    parseFailed: '解析失败，暂不能进入审核；请先重新解析。',
    notStarted: '解析与分析完成后进入审核。',
    reviewerOnly: '已分析 {fetched} / {total} 块（{pct}），低于 {min}%：等待审核人给出退回/拒绝结论；你仍可重新分析。',
    notReady: '当前阶段无审核动作。',
  },

  source: { file: '文件上传', url: 'URL 导入', markdown: '手工 Markdown' },

  empty: {
    noKb: { title: '该空间还没有知识库', desc: '新建一个知识库后即可上传文档；创建需要 WeKnora 侧已配置 embedding 模型。', action: '新建知识库' },
    noDoc: { title: '这个库还是空的', desc: '上传第一份资料后，它会进入解析 → 分析 → 审核 → 入库的流程。', action: '上传文档' },
    filterNoDoc: { title: '没有符合筛选条件的文档', desc: '请调整或清除筛选条件后重试。', action: '清除筛选' },
    chunkNotReady: { title: '解析完成后可查看分块', desc: '当前文档尚未解析完成；可先刷新状态或查看阶段信息。', action: '刷新状态' },
    chunkEmpty: { title: '解析完成但没有任何分块', desc: '这是 R1 阻断项：可能是扫描件或加密文件，请重新解析或更换源文件。', action: '重新解析' },
    analysisNone: { title: '初步分析尚未完成', desc: '解析完成后系统会自动分析；也可以手动触发重新分析。', action: '重新分析' },
    analysisUnavailable: { title: '分析暂不可用', desc: '拉取分块失败，文档仍停留在“分析中”，不会进入待审核。', action: '重新分析' },
    reviewNotReady: { title: '解析与分析完成后进入审核', desc: '当前阶段还不能提交审核结论。', action: '查看阶段信息' },
    noTarget: { title: '尚未配置正式库', desc: '通过后无法入库：请在知识库设置中配置与源库同类型、同 embedding 模型的正式库。', action: '去设置' },
    noDocAll: { title: '还没有任何文档', desc: '先选择知识库并上传第一篇文档。', action: '去知识库' },
    auditNone: { title: '暂无操作记录', desc: '上传、解析、分析、审核、入库的每一步都会写入审计，完成一次操作后即可看到。', action: '返回知识库' },
    auditFiltered: { title: '没有符合筛选条件的记录', desc: '请调整筛选条件。', action: '清除筛选' },
  },

  errors: {
    E_IDENTITY_REQUIRED: '请先在顶栏填写操作人姓名并选择角色',
    E_ROLE_FORBIDDEN: '当前角色没有该操作权限',
    E_NOT_CONFIGURED: '尚未配置 WeKnora 连接，请先到“连接 WeKnora”页面完成配置或切换到演示模式',
    E_ARGUMENT: '参数不合法',
  },

  hints: {
    mockOnly: '演示模式：可使用“推进解析”按钮快速到达终态',
    identityLimit: '当前身份为单机演示级（请求头声明），不构成合规审计。',
    approveNotIngest: '通过 ≠ 入库：通过后还需 Admin 手动确认入库。',
    destructiveReparse: '重新解析会删除现有内容并重建，已有审核结论将失效。',
    ingestMove: '文档将从隔离库移入正式库，隔离库不再保留副本。',
    noRealInstance: '本环境未连接真实 WeKnora 实例；真实模式仅提供接口适配与错误分类。',
  },
};
