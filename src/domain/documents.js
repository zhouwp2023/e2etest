'use strict';

const crypto = require('node:crypto');
const { AppError } = require('./errors');
const { analyze } = require('./analysis');
const stateMachine = require('./state');

function newDocId() {
  return `doc_${crypto.randomBytes(4).toString('hex')}`;
}

/** 分块拉取（pageSize ≤ 100，最多 fetchCapChunks） */
async function fetchChunks(adapter, knowledgeId, cap, scenario) {
  const pageSize = 100;
  const first = await adapter.listChunks(knowledgeId, { page: 1, pageSize, scenario });
  const total = Number.isFinite(first.total) ? first.total : first.items.length;
  const items = [...first.items];
  let page = 1;
  const limit = Math.max(0, Math.min(total, cap));
  while (items.length < limit && page < 200) {
    page += 1;
    const next = await adapter.listChunks(knowledgeId, { page, pageSize, scenario });
    if (!next.items.length) break;
    items.push(...next.items);
  }
  return { chunks: items.slice(0, cap), total, fetched: Math.min(items.length, cap, total) };
}

class DocumentService {
  constructor({ configRepo, docsRepo, analysisRepo, kbsRepo, kbService, adapter, audit, now }) {
    this.configRepo = configRepo;
    this.docsRepo = docsRepo;
    this.analysisRepo = analysisRepo;
    this.kbsRepo = kbsRepo;
    this.kbService = kbService;
    this.adapter = adapter;
    this.audit = audit;
    this.now = now || (() => new Date());
  }

  limits() {
    return this.configRepo.get().limits;
  }

  isoNow() {
    return this.now().toISOString();
  }

  getOrThrow(id) {
    const doc = this.docsRepo.get(id);
    if (!doc) {
      throw new AppError('E_NOT_FOUND', {
        message: '找不到该文档记录',
        hint: '请返回文档列表刷新后重试',
        detail: { id },
      });
    }
    return doc;
  }

  /** 审核领取只用于单人审核闸门；读视图时过期锁视为不存在，写动作时补一条超时审计。 */
  reviewLockInfo(doc, actor) {
    const lock = doc && doc.reviewLock;
    if (!lock) return null;
    const expiresAt = Date.parse(lock.expiresAt || '');
    const now = (this.now ? this.now() : new Date()).getTime();
    const active = Number.isFinite(expiresAt) && expiresAt > now;
    return {
      by: lock.by || '未知',
      role: lock.role || '',
      claimedAt: lock.claimedAt || null,
      expiresAt: lock.expiresAt || null,
      active,
      expired: Number.isFinite(expiresAt) ? !active : true,
      remainingMs: active ? Math.max(0, expiresAt - now) : 0,
      mine: Boolean(actor && lock.by === actor.name),
    };
  }

  async clearExpiredReviewLock(doc, actor) {
    const info = this.reviewLockInfo(doc, actor);
    if (!info || !info.expired) return false;
    doc.reviewLock = null;
    doc.updatedAt = this.isoNow();
    await this.docsRepo.save(doc);
    await this.audit.record({
      actor: actor ? actor.name : 'system',
      role: actor ? actor.role : 'system',
      action: 'review.claim_expired',
      targetType: 'document',
      targetId: doc.id,
      note: `领取人 ${info.by} 超时未提交结论，已自动释放`,
      detail: { previousOwner: info.by, expiresAt: info.expiresAt },
    });
    return true;
  }

  async claimReview(id, actor) {
    const doc = this.getOrThrow(id);
    if (doc.state !== 'awaiting_review') {
      stateMachine.rejectTransition(doc, 'claim', { role: actor.role, limits: this.limits() });
    }
    await this.clearExpiredReviewLock(doc, actor);
    const active = this.reviewLockInfo(doc, actor);
    if (active && active.active && active.by !== actor.name) {
      throw new AppError('E_REVIEW_CLAIMED', {
        message: `该文档已由 ${active.by} 领取`,
        hint: '请让对方提交结论或释放领取；Admin 可强制释放',
        detail: { by: active.by, expiresAt: active.expiresAt, remainingMs: active.remainingMs },
      });
    }
    doc.reviewLock = {
      by: actor.name,
      role: actor.role,
      claimedAt: this.isoNow(),
      expiresAt: new Date((this.now ? this.now() : new Date()).getTime() + this.limits().reviewLockMs).toISOString(),
    };
    doc.updatedAt = this.isoNow();
    await this.docsRepo.save(doc);
    if (!active || !active.active) {
      await this.audit.record({
        actor: actor.name,
        role: actor.role,
        action: 'review.claim',
        targetType: 'document',
        targetId: doc.id,
        note: '领取审核任务',
        detail: { expiresAt: doc.reviewLock.expiresAt },
      });
    }
    return this.view(doc.id, actor);
  }

  async releaseReview(id, actor, { force = false } = {}) {
    const doc = this.getOrThrow(id);
    const active = this.reviewLockInfo(doc, actor);
    if (!active || !active.active) {
      doc.reviewLock = null;
      await this.docsRepo.save(doc);
      return this.view(doc.id, actor);
    }
    if (active.by !== actor.name && !force) {
      throw new AppError('E_REVIEW_CLAIMED', {
        message: `该文档由 ${active.by} 领取，只有本人或 Admin 可以释放`,
        detail: { by: active.by, expiresAt: active.expiresAt },
      });
    }
    if (force && actor.role !== 'admin') {
      throw new AppError('E_ROLE_FORBIDDEN', { detail: { required: 'admin', operation: 'review.release.force' } });
    }
    doc.reviewLock = null;
    doc.updatedAt = this.isoNow();
    await this.docsRepo.save(doc);
    await this.audit.record({
      actor: actor.name,
      role: actor.role,
      action: 'review.release',
      targetType: 'document',
      targetId: doc.id,
      note: force ? `强制释放 ${active.by} 的领取` : '主动释放领取',
      detail: { previousOwner: active.by, forced: Boolean(force) },
    });
    return this.view(doc.id, actor);
  }

  async ensureReviewClaim(doc, actor) {
    const active = this.reviewLockInfo(doc, actor);
    if (active && active.active && !active.mine) {
      throw new AppError('E_REVIEW_CLAIMED', {
        message: `该文档已由 ${active.by} 领取，当前为只读`,
        hint: '请等待对方释放或提交结论；Admin 可强制释放',
        detail: { by: active.by, expiresAt: active.expiresAt, remainingMs: active.remainingMs },
      });
    }
    if (active && active.expired) await this.clearExpiredReviewLock(doc, actor);
    const current = this.reviewLockInfo(doc, actor);
    if (current && current.active && current.mine) {
      doc.reviewLock.expiresAt = new Date((this.now ? this.now() : new Date()).getTime() + this.limits().reviewLockMs).toISOString();
      await this.docsRepo.save(doc);
      return;
    }
    if (doc.state === 'awaiting_review' || (doc.state === 'analyzing' && doc.analysis)) {
      doc.reviewLock = {
        by: actor.name,
        role: actor.role,
        claimedAt: this.isoNow(),
        expiresAt: new Date((this.now ? this.now() : new Date()).getTime() + this.limits().reviewLockMs).toISOString(),
      };
      doc.updatedAt = this.isoNow();
      await this.docsRepo.save(doc);
      await this.audit.record({
        actor: actor.name,
        role: actor.role,
        action: 'review.claim',
        targetType: 'document',
        targetId: doc.id,
        note: '提交审核结论时自动领取',
        detail: { expiresAt: doc.reviewLock.expiresAt },
      });
    }
  }

  snapshot(remote) {
    return {
      parseStatus: remote.parseStatus,
      errorMessage: remote.errorMessage || null,
      lastActivityAt: remote.lastActivityAt || null,
      processedAt: remote.processedAt || null,
      stallState: remote.stallState || null,
      fileSize: remote.fileSize,
      fileType: remote.fileType,
      chunkCount: remote.chunkCount,
    };
  }

  async createFromUpload({ kbId, sourceType, sourceRef, title, uploader, remote, targetKbId = null }) {
    if (!remote || !remote.id) {
      throw new AppError('E_CONTRACT_INVALID', {
        message: 'WeKnora 未返回文档 ID，已拒绝创建本地记录',
        detail: { sourceType },
      });
    }
    const now = this.isoNow();
    const doc = {
      id: newDocId(),
      kbId,
      targetKbId,
      knowledgeId: remote.id,
      title: title || remote.title || '未命名',
      sourceType,
      sourceRef: sourceRef || {},
      uploader: { name: uploader.name, role: uploader.role },
      state: 'uploaded',
      createdAt: now,
      updatedAt: now,
      remote: this.snapshot(remote),
      analysis: null,
      review: null,
      reviewHistory: [],
      ingest: null,
      flags: {
        parseStartedAudited: false,
        parseCompletedAudited: false,
        parseFailedAudited: false,
        resubmitPending: false,
      },
      schemaVersion: 1,
    };
    await this.docsRepo.save(doc);
    return doc;
  }

  // ---------- 上传 ----------

  async uploadFile({ kbId, fileName, bytes, contentType, scenario }, actor) {
    const kb = await this.kbService.get(kbId);
    this.assertUploadable(kb);
    const size = bytes ? bytes.length : 0;
    if (size > this.limits().maxUploadBytes) {
      throw new AppError('E_PAYLOAD_TOO_LARGE', {
        message: `文件超过上限：${size} 字节 > ${this.limits().maxUploadBytes} 字节`,
        hint: `请压缩到 ${Math.round(this.limits().maxUploadBytes / 1024 / 1024)} MB 以内，上限由配置 MAX_UPLOAD_BYTES 决定`,
      });
    }
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'upload.file',
        targetType: 'document',
        targetId: null,
        note: fileName,
        detail: { kbId, fileName, size, contentType: contentType || null },
      },
      async () => {
        const remote = await this.adapter.uploadFile(kbId, { fileName, bytes, contentType, scenario });
        const doc = await this.createFromUpload({
          kbId,
          sourceType: 'file',
          sourceRef: { fileName, size, contentType: contentType || null },
          title: remote.title || fileName,
          uploader: actor,
          remote,
        });
        const initial = await this.view(doc.id, actor);
        await this.refresh(doc.id, actor).catch(() => null);
        return { value: initial, targetId: doc.id, detail: { docId: doc.id, knowledgeId: remote.id } };
      },
    );
  }

  async importUrl({ kbId, url, title, scenario }, actor) {
    const kb = await this.kbService.get(kbId);
    this.assertUploadable(kb);
    let parsed;
    try {
      parsed = new URL(String(url || ''));
    } catch {
      throw new AppError('E_VALIDATION', { message: 'URL 格式不合法', hint: '请填写以 http:// 或 https:// 开头的地址' });
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      throw new AppError('E_VALIDATION', { message: 'URL 必须是 http 或 https 地址' });
    }
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'upload.url',
        targetType: 'document',
        targetId: null,
        note: String(url),
        detail: { kbId, url: String(url) },
      },
      async () => {
        const remote = await this.adapter.importUrl(kbId, { url: String(url), title, scenario });
        const doc = await this.createFromUpload({
          kbId,
          sourceType: 'url',
          sourceRef: { url: String(url) },
          title: title || remote.title || String(url),
          uploader: actor,
          remote,
        });
        const initial = await this.view(doc.id, actor);
        await this.refresh(doc.id, actor).catch(() => null);
        return { value: initial, targetId: doc.id, detail: { docId: doc.id, knowledgeId: remote.id } };
      },
    );
  }

  async createMarkdown({ kbId, title, content, status, scenario }, actor) {
    const kb = await this.kbService.get(kbId);
    this.assertUploadable(kb);
    const body = String(content || '');
    if (!body.trim()) throw new AppError('E_VALIDATION', { message: 'Markdown 内容不能为空', detail: { field: 'content' } });
    if (body.length > 200000) {
      throw new AppError('E_VALIDATION', { message: `Markdown 内容超长：${body.length} 字符 > 200000`, detail: { field: 'content' } });
    }
    const docStatus = status === 'draft' ? 'draft' : 'publish';
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'upload.markdown',
        targetType: 'document',
        targetId: null,
        note: title || '手工 Markdown',
        detail: { kbId, title: title || null, chars: body.length, status: docStatus },
      },
      async () => {
        const remote = await this.adapter.createMarkdown(kbId, { title, content: body, status: docStatus, scenario });
        const doc = await this.createFromUpload({
          kbId,
          sourceType: 'markdown',
          sourceRef: { chars: body.length, status: docStatus },
          title: title || remote.title || '手工 Markdown',
          uploader: actor,
          remote,
        });
        const initial = await this.view(doc.id, actor);
        await this.refresh(doc.id, actor).catch(() => null);
        return {
          value: { ...initial, draftHint: docStatus === 'draft' ? '草稿不参与检索，需发布后才进入解析' : null },
          targetId: doc.id,
          detail: { docId: doc.id, knowledgeId: remote.id, status: docStatus },
        };
      },
    );
  }

  assertUploadable(kb) {
    if (kb.type !== 'document') {
      throw new AppError('E_VALIDATION', {
        message: `该知识库类型为 ${kb.type}，本后台不支持向其上传文档`,
        hint: '请选择 type=document 的知识库',
      });
    }
  }

  // ---------- 查询 ----------

  list({ kbId, state, parseStatus, sourceType, q, page = 1, pageSize = 20 } = {}) {
    let items = this.docsRepo.all();
    if (kbId) items = items.filter((d) => d.kbId === kbId);
    if (state) items = items.filter((d) => d.state === state);
    if (parseStatus) items = items.filter((d) => (d.remote && d.remote.parseStatus) === parseStatus);
    if (sourceType) items = items.filter((d) => d.sourceType === sourceType);
    if (q) {
      const needle = String(q).toLowerCase();
      items = items.filter((d) => String(d.title).toLowerCase().includes(needle));
    }
    items = [...items].sort((a, b) => {
      const diff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (diff !== 0) return diff;
      return String(b.id).localeCompare(String(a.id));
    });
    const total = items.length;
    const size = Math.max(1, Math.min(200, Number(pageSize) || 20));
    const current = Math.max(1, Number(page) || 1);
    const slice = items.slice((current - 1) * size, current * size);
    return { items: slice.map((d) => this.summarize(d)), total, page: current, pageSize: size };
  }

  chunkCountFor(doc) {
    if (!doc || !doc.remote) return null;
    if (doc.remote.chunkCount != null) return doc.remote.chunkCount;
    // 真实 WeKnora 的 knowledge 列表/详情不保证回传 chunk_count，但分析快照
    // 一定知道本次实际读取的分块总数。用它兜底，避免界面出现「分析 1/1 但分块 —」。
    const analyzed = doc.analysis && doc.analysis.coverage ? doc.analysis.coverage.total : null;
    return analyzed == null ? null : analyzed;
  }

  summarize(doc) {
    const limits = this.limits();
    const derived = this.derived(doc, limits);
    return {
      id: doc.id,
      title: doc.title,
      kbId: doc.kbId,
      knowledgeId: doc.knowledgeId,
      sourceType: doc.sourceType,
      uploader: doc.uploader,
      state: doc.state,
      stateLabel: stateMachine.stateLabel(doc.state),
      parseStatus: doc.remote ? doc.remote.parseStatus : null,
      parseStatusLabel: stateMachine.parseStatusLabel(doc.remote ? doc.remote.parseStatus : null),
      errorMessage: doc.remote ? doc.remote.errorMessage : null,
      stalled: derived.stalled,
      backlog: derived.backlog,
      stalledLabel: derived.stalledLabel,
      chunkCount: this.chunkCountFor(doc),
      risk: doc.analysis ? doc.analysis.risk : null,
      coverage: doc.analysis ? doc.analysis.coverage : null,
      analysisStatus: doc.analysis ? doc.analysis.status : null,
      ingestStatus: doc.ingest ? doc.ingest.status : null,
      stallState: doc.remote ? doc.remote.stallState : null,
      frozen: Boolean(doc.remote && doc.remote.frozen),
      // 列表轮询是否应继续推进该文档（与 refreshInflight 同源，避免前后端各写一套判定）
      autoAdvance: this.autoAdvanceable(doc),
      updatedAt: doc.updatedAt,
      createdAt: doc.createdAt,
      source: this.adapter.source,
    };
  }

  /**
   * 「还值得自动刷新」的判定（N-2 / R-04 #3：失败退避或停止，不制造请求风暴）。
   * - `uploaded`：解析尚未开始 → 推进；
   * - `parsing`：远端确实在动（未 frozen、不在排队）→ 推进；
   * - `analyzing`：分析尚未产出 → 推进（产出后 partial/failed 重跑无收益，交给人工 reanalyze）；
   * - `ingesting`：移动任务未终态 → 推进（终态但无法确认目标文档的情况交人工 refresh，不重复回放）。
   */
  autoAdvanceable(doc) {
    if (!doc) return false;
    if (doc.state === 'uploaded') return true;
    if (doc.state === 'parsing') {
      const remote = doc.remote || {};
      if (remote.frozen) return false;
      return !['stalled', 'queued'].includes(remote.stallState);
    }
    if (doc.state === 'analyzing') return !doc.analysis;
    if (doc.state === 'ingesting') {
      const status = doc.ingest && doc.ingest.status;
      return status !== 'completed' && status !== 'failed';
    }
    return false;
  }

  derived(doc, limits) {
    const parseStatus = doc.remote ? doc.remote.parseStatus : null;
    const active = stateMachine.ACTIVE_PARSE.includes(parseStatus);
    const lastAt = doc.remote && doc.remote.lastActivityAt ? Date.parse(doc.remote.lastActivityAt) : NaN;
    const stalledForMs = active && Number.isFinite(lastAt) ? Math.max(0, this.now().getTime() - lastAt) : null;
    const stalled = stalledForMs !== null && stalledForMs > limits.stallAfterMs;
    const backlog = Boolean(doc.remote && doc.remote.stallState === 'queued');
    let stalledLabel = null;
    if (stalled) stalledLabel = `疑似停滞 · 已静默 ${Math.floor(stalledForMs / 60000)} 分钟`;
    else if (backlog) stalledLabel = '实例繁忙，仍在排队';
    return { stalled, stalledForMs, backlog, stalledLabel };
  }

  async view(id, actor) {
    const doc = this.getOrThrow(id);
    const limits = this.limits();
    const derived = this.derived(doc, limits);
    let targetKbId = doc.targetKbId || null;
    if (!targetKbId) {
      targetKbId = await this.kbService.effectiveProductionKbId(doc.kbId).catch(() => null);
    }
    let targetError = null;
    if (['approved', 'ingest_failed'].includes(doc.state)) {
      const check = await this.kbService
        .checkTarget({ sourceKbId: doc.kbId, targetKbId })
        .catch((e) => ({ ok: false, reason: e.message }));
      if (!check.ok) targetError = check.reason;
    }
    const reviewLock = this.reviewLockInfo(doc, actor);
    let actions = stateMachine.allowedActions(doc, { role: actor.role, limits, targetError });
    if (reviewLock && reviewLock.active && !reviewLock.mine) {
      const locked = ['approve', 'return', 'reject', 'reanalyze'];
      actions = actions.map((item) => locked.includes(item.action)
        ? { ...item, enabled: false, reasonCode: 'E_REVIEW_CLAIMED', reason: `该文档已由 ${reviewLock.by} 领取，剩余 ${Math.max(1, Math.ceil(reviewLock.remainingMs / 60000))} 分钟` }
        : item);
    }
    return {
      id: doc.id,
      title: doc.title,
      kbId: doc.kbId,
      knowledgeId: doc.knowledgeId,
      targetKbId,
      sourceType: doc.sourceType,
      sourceRef: doc.sourceRef,
      uploader: doc.uploader,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      parseStatus: doc.remote ? doc.remote.parseStatus : null,
      parseStatusLabel: stateMachine.parseStatusLabel(doc.remote ? doc.remote.parseStatus : null),
      errorMessage: doc.remote ? doc.remote.errorMessage : null,
      stallState: doc.remote ? doc.remote.stallState : null,
      stalled: derived.stalled,
      stalledForMs: derived.stalledForMs,
      stalledLabel: derived.stalledLabel,
      backlog: derived.backlog,
      state: doc.state,
      stateLabel: stateMachine.stateLabel(doc.state),
      chunkCount: this.chunkCountFor(doc),
      analysis: doc.analysis
        ? {
            status: doc.analysis.status,
            risk: doc.analysis.risk,
            coverage: doc.analysis.coverage,
            blockers: doc.analysis.blockers || 0,
            blockerRules: doc.analysis.blockerRules || [],
            warnings: doc.analysis.warnings || 0,
            version: doc.analysis.version,
            at: doc.analysis.at,
            error: doc.analysis.error || null,
          }
        : null,
      review: doc.review,
      reviewHistory: doc.reviewHistory || [],
      ingest: doc.ingest,
      reviewLock: reviewLock ? {
        by: reviewLock.by,
        role: reviewLock.role,
        active: reviewLock.active,
        mine: reviewLock.mine,
        claimedAt: reviewLock.claimedAt,
        expiresAt: reviewLock.expiresAt,
        remainingMs: reviewLock.remainingMs,
      } : null,
      reviewClaimable: Boolean(doc.state === 'awaiting_review' && stateMachine.REVIEW_ROLES.includes(actor.role) && !(reviewLock && reviewLock.active)),
      reviewReleasable: Boolean(reviewLock && reviewLock.active && (reviewLock.mine || actor.role === 'admin')),
      allowedActions: actions,
      autoAdvance: this.autoAdvanceable(doc),
      targetError,
      source: this.adapter.source,
      limits: {
        fetchCapChunks: limits.fetchCapChunks,
        riskCapCoverage: limits.riskCapCoverage,
        approveCoverageMin: limits.approveCoverageMin,
        stallAfterMs: limits.stallAfterMs,
        maxUploadBytes: limits.maxUploadBytes,
        reviewLockMs: limits.reviewLockMs,
      },
    };
  }

  // ---------- 刷新 / 分析 ----------

  async refresh(id, actor, opts = {}) {
    const doc = this.getOrThrow(id);
    const remote = await this.adapter.getDocument(doc.knowledgeId);
    if (!remote || !remote.id) {
      throw new AppError('E_CONTRACT_INVALID', { message: 'WeKnora 未返回文档 ID', detail: { docId: doc.id } });
    }
    const prevStatus = doc.remote ? doc.remote.parseStatus : null;
    const prevState = doc.state;
    const at = this.isoNow();

    if (prevStatus && prevStatus !== remote.parseStatus) {
      await this.audit.record({
        actor: actor.name,
        role: actor.role,
        action: 'state.reconcile',
        targetType: 'document',
        targetId: doc.id,
        note: '以远端状态为准',
        detail: { from: prevStatus, to: remote.parseStatus, localState: prevState },
      });
    }

    doc.remote = this.snapshot(remote);
    doc.updatedAt = at;

    if (doc.state === 'uploaded' || doc.state === 'parsing') {
      if (remote.parseStatus === 'completed') {
        doc.state = 'analyzing';
        if (!doc.flags.parseCompletedAudited) {
          doc.flags.parseCompletedAudited = true;
          await this.audit.record({
            actor: actor.name,
            role: actor.role,
            action: 'parse.completed',
            targetType: 'document',
            targetId: doc.id,
            detail: { chunkCount: remote.chunkCount },
          });
        }
        await this.docsRepo.save(doc);
        await this.runAnalysis(doc, actor, { throwOnError: false });
        return this.view(doc.id, actor);
      }
      if (stateMachine.isFailParse(remote.parseStatus)) {
        doc.state = 'parse_failed';
        if (!doc.flags.parseFailedAudited) {
          doc.flags.parseFailedAudited = true;
          await this.audit.record({
            actor: actor.name,
            role: actor.role,
            action: 'parse.failed',
            targetType: 'document',
            targetId: doc.id,
            result: 'failed',
            note: remote.parseStatus === 'cancelled' ? '远端已取消' : remote.errorMessage || '',
            detail: { parseStatus: remote.parseStatus, errorMessage: remote.errorMessage },
          });
        }
        await this.docsRepo.save(doc);
        return this.view(doc.id, actor);
      }
      doc.state = 'parsing';
      if (!doc.flags.parseStartedAudited) {
        doc.flags.parseStartedAudited = true;
        await this.audit.record({
          actor: actor.name,
          role: actor.role,
          action: 'parse.started',
          targetType: 'document',
          targetId: doc.id,
          detail: { parseStatus: remote.parseStatus },
        });
      }
      await this.docsRepo.save(doc);
      return this.view(doc.id, actor);
    }

    // partial 是「拉取上限决定的事实」，重跑必然得到同一结果（无收益），且会被列表轮询放大成分析/审计风暴
    if (doc.state === 'analyzing' && (!doc.analysis || doc.analysis.status === 'failed')) {
      await this.docsRepo.save(doc);
      await this.runAnalysis(doc, actor, { throwOnError: false });
      return this.view(doc.id, actor);
    }

    if (doc.state === 'ingesting') {
      await this.docsRepo.save(doc);
      await this.pollIngest(doc.id, actor);
      return this.view(doc.id, actor);
    }

    await this.docsRepo.save(doc);
    return this.view(doc.id, actor);
  }

  async runAnalysis(doc, actor, { throwOnError = false, scenario } = {}) {
    const at = this.isoNow();
    const limits = this.limits();
    try {
      const { chunks, total, fetched } = await fetchChunks(this.adapter, doc.knowledgeId, limits.fetchCapChunks, scenario);
      const snap = analyze({
        docId: doc.id,
        knowledgeId: doc.knowledgeId,
        remote: doc.remote,
        chunks,
        total,
        fetched,
        limits,
        analyzedAt: at,
      });
      await this.analysisRepo.save(snap);
      const pct = snap.coverage.ratio * 100;
      const coverageOk = pct >= limits.approveCoverageMin;
      if (doc.remote && total != null && Number.isFinite(Number(total))) {
        doc.remote.chunkCount = Number(total);
      }
      doc.analysis = {
        status: coverageOk ? 'done' : 'partial',
        risk: snap.risk,
        coverage: snap.coverage,
        blockers: snap.blockers,
        blockerRules: snap.blockerRules,
        warnings: snap.warnings,
        version: snap.analyzerVersion,
        at,
        error: null,
      };
      if (coverageOk) {
        if (doc.state === 'analyzing') {
          doc.state = 'awaiting_review';
          await this.audit.record({
            actor: actor.name,
            role: actor.role,
            action: 'analysis.done',
            targetType: 'document',
            targetId: doc.id,
            detail: { risk: snap.risk, coverage: snap.coverage, analyzerVersion: snap.analyzerVersion },
          });
          if (doc.flags.resubmitPending) {
            doc.flags.resubmitPending = false;
            await this.audit.record({
              actor: actor.name,
              role: actor.role,
              action: 'review.resubmit',
              targetType: 'document',
              targetId: doc.id,
              note: '重新分析达标后自动重新提交审核',
              detail: { from: 'returned', to: 'awaiting_review' },
            });
          }
        }
      } else {
        await this.audit.record({
          actor: actor.name,
          role: actor.role,
          action: 'analysis.failed',
          targetType: 'document',
          targetId: doc.id,
          result: 'failed',
          note: `覆盖率 ${Math.round(pct * 100) / 100}% 低于 ${limits.approveCoverageMin}%`,
          detail: { reason: 'coverage_low', ratio: snap.coverage.ratio, approveCoverageMin: limits.approveCoverageMin },
        });
      }
      doc.updatedAt = this.isoNow();
      await this.docsRepo.save(doc);
      return snap;
    } catch (e) {
      doc.analysis = {
        status: 'failed',
        risk: null,
        coverage: { fetched: 0, total: 0, ratio: 0 },
        blockers: 0,
        blockerRules: [],
        warnings: 0,
        version: 'analyzer-v1',
        at,
        error: e.code || 'E_INTERNAL',
      };
      doc.updatedAt = this.isoNow();
      await this.docsRepo.save(doc);
      await this.audit.record({
        actor: actor.name,
        role: actor.role,
        action: 'analysis.failed',
        targetType: 'document',
        targetId: doc.id,
        result: 'failed',
        detail: { code: e.code, message: e.message },
      });
      if (throwOnError) throw e;
      return null;
    }
  }

  async analyze(id, actor, options = {}) {
    const doc = this.getOrThrow(id);
    const lock = this.reviewLockInfo(doc, actor);
    if (lock && lock.active && !lock.mine) {
      throw new AppError('E_REVIEW_CLAIMED', {
        message: `该文档已由 ${lock.by} 领取，当前为只读`,
        detail: { by: lock.by, expiresAt: lock.expiresAt },
      });
    }
    if (!['analyzing', 'awaiting_review', 'returned'].includes(doc.state)) {
      stateMachine.rejectTransition(doc, 'reanalyze', { role: actor.role, limits: this.limits() });
    }
    if (doc.state === 'awaiting_review' && !stateMachine.REVIEW_ROLES.includes(actor.role)) {
      throw new AppError('E_ROLE_FORBIDDEN', { detail: { action: 'reanalyze', required: 'reviewer|admin' } });
    }
    if (doc.remote && doc.remote.parseStatus !== 'completed') {
      throw new AppError('E_PARSE_NOT_COMPLETED', { detail: { parseStatus: doc.remote.parseStatus } });
    }
    const fromReturned = doc.state === 'returned';
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'review.reanalyze',
        targetType: 'document',
        targetId: doc.id,
        note: '重新拉取分块并分析',
        detail: { from: doc.state },
      },
      async () => {
        doc.state = 'analyzing';
        if (fromReturned) doc.flags.resubmitPending = true;
        doc.updatedAt = this.isoNow();
        await this.docsRepo.save(doc);
        const snap = await this.runAnalysis(doc, actor, { throwOnError: true, scenario: options.scenario });
        return {
          value: await this.view(doc.id, actor),
          detail: { risk: snap.risk, coverage: snap.coverage },
        };
      },
    );
  }

  // ---------- 审核 ----------

  async review(id, { decision, note }, actor) {
    const doc = this.getOrThrow(id);
    const text = String(note || '').trim();
    const limits = this.limits();
    const percent = stateMachine.coveragePercent({ doc, limits });

    if (!['approve', 'return', 'reject', 'resubmit'].includes(decision)) {
      throw new AppError('E_VALIDATION', {
        message: 'decision 必须是 approve / return / reject / resubmit',
        detail: { decision },
      });
    }

    if (decision !== 'resubmit') {
      await this.ensureReviewClaim(doc, actor);
    } else {
      const active = this.reviewLockInfo(doc, actor);
      if (active && active.active && !active.mine) {
        throw new AppError('E_REVIEW_CLAIMED', {
          message: `该文档已由 ${active.by} 领取，当前为只读`,
          detail: { by: active.by, expiresAt: active.expiresAt },
        });
      }
    }

    if (decision === 'approve') {
      // AC-R23：存在阻断项时优先报阻断项（比覆盖率更具体，便于审核人定位问题）
      if (doc.analysis && doc.analysis.blockers > 0) {
        throw new AppError('E_BLOCKERS_PRESENT', {
          detail: { rules: doc.analysis.blockerRules, blockers: doc.analysis.blockers },
        });
      }
      if (doc.state === 'analyzing' && doc.analysis && doc.analysis.status === 'partial' && percent < limits.approveCoverageMin) {
        // SD-03：低覆盖率时按验收标准返回 422，而非 409
        throw new AppError('E_COVERAGE_TOO_LOW', {
          message: '分析覆盖率不足，不能通过',
          detail: { ratio: doc.analysis.coverage.ratio, min: limits.approveCoverageMin, currentState: doc.state },
        });
      }
      if (doc.state !== 'awaiting_review') {
        stateMachine.rejectTransition(doc, 'approve', { role: actor.role, limits });
      }
      if (!doc.remote || doc.remote.parseStatus !== 'completed') {
        throw new AppError('E_PARSE_NOT_COMPLETED', { detail: { parseStatus: doc.remote && doc.remote.parseStatus } });
      }
      if (percent < limits.approveCoverageMin) {
        throw new AppError('E_COVERAGE_TOO_LOW', {
          detail: { ratio: doc.analysis ? doc.analysis.coverage.ratio : 0, min: limits.approveCoverageMin },
        });
      }
    }

    if (decision === 'resubmit') {
      if (doc.state !== 'returned') {
        stateMachine.rejectTransition(doc, 'resubmit', { role: actor.role, limits });
      }
      const snap = doc.analysis;
      if (!snap || !snap.coverage || percent < limits.approveCoverageMin) {
        throw new AppError('E_COVERAGE_TOO_LOW', {
          message: '尚无可用的分析结果或覆盖率不足，不能重新提交审核',
          detail: { ratio: snap && snap.coverage ? snap.coverage.ratio : 0, min: limits.approveCoverageMin },
        });
      }
    }

    if (decision === 'return' || decision === 'reject') {
      // B-1（D-R1）：分析已产出时，analyzing 也允许人工结论；approve 仍由上面的覆盖率守卫拒绝
      const analysisReady = doc.state === 'analyzing' && Boolean(doc.analysis && doc.analysis.status);
      const allowedStates = (decision === 'reject' ? ['awaiting_review', 'returned'] : ['awaiting_review']).concat(
        analysisReady ? ['analyzing'] : [],
      );
      if (!allowedStates.includes(doc.state)) {
        stateMachine.rejectTransition(doc, decision, { role: actor.role, limits });
      }
      if (text.length < 10) {
        throw new AppError('E_NOTE_REQUIRED', {
          message: decision === 'return' ? '退回必须填写不少于 10 字的说明' : '拒绝必须填写不少于 10 字的说明',
          detail: { length: text.length, min: 10 },
        });
      }
    }

    const actionMap = {
      approve: 'review.approve',
      return: 'review.return',
      reject: 'review.reject',
      resubmit: 'review.resubmit',
    };
    const toMap = {
      approve: 'approved',
      return: 'returned',
      reject: 'rejected',
      resubmit: 'awaiting_review',
    };
    const selfReview = doc.uploader && doc.uploader.name === actor.name;

    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: actionMap[decision],
        targetType: 'document',
        targetId: doc.id,
        note: text,
        detail: { from: doc.state, to: toMap[decision], selfReview, decision },
      },
      async () => {
        // 结论历史：旧结论保留并标记被覆盖
        if (doc.review) {
          doc.reviewHistory = [
            ...(doc.reviewHistory || []),
            {
              ...doc.review,
              supersededAt: this.isoNow(),
              supersededBy: decision,
            },
          ];
        }
        doc.review = {
          conclusion: decision,
          note: text,
          at: this.isoNow(),
          by: { name: actor.name, role: actor.role },
          selfReview,
        };
        doc.state = toMap[decision];
        doc.reviewLock = null;
        doc.updatedAt = this.isoNow();
        await this.docsRepo.save(doc);
        return {
          value: await this.view(doc.id, actor),
          detail: { to: doc.state, selfReview },
        };
      },
    );
  }

  /**
   * 批量刷新「在途」文档（M-2）：列表页轮询用，复用 refresh，不写第二套逻辑。
   * 只挑「还值得自动推进」的文档（`autoAdvanceable`）——分析已产出、任务已终态、远端已冻结的
   * 文档靠人工动作推进，否则轮询永不收敛（N-2）。
   * 单条失败不抛出：一篇上游 404 不能让整个列表 500；失败明细单独返回，不计入 count（N-5）。
   */
  async refreshInflight({ kbId, actor, limit = 20 } = {}) {
    const targets = this.docsRepo
      .all()
      .filter((d) => (!kbId || d.kbId === kbId) && this.autoAdvanceable(d))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, Math.max(1, Math.min(50, Number(limit) || 20)));
    const refreshed = [];
    const failed = [];
    for (const doc of targets) {
      try {
        await this.refresh(doc.id, actor);
        refreshed.push(doc.id);
      } catch (e) {
        failed.push({ docId: doc.id, code: (e && e.code) || 'E_INTERNAL' });
      }
    }
    return { refreshed, failed, count: refreshed.length };
  }

  /**
   * U-2：把适配器声明的远端文档镜像成本地台账记录（幂等；不写审计、不做业务判定）。
   * 只在适配器声明 `mirrorDocs` 时生效 —— 业务层不写 `if (mode === 'mock')`（INV-1）。
   */
  async syncMirrorDocs({ actor = { name: '系统', role: 'admin' }, prune = false } = {}) {
    if (!this.adapter || !this.adapter.mirrorDocs) {
      return { skipped: true, reason: 'adapter_not_mirroring', created: 0, removed: 0 };
    }
    const kbs = await this.adapter.listKbs();
    let created = 0;
    let removed = 0;
    const seen = new Set();
    for (const kb of kbs) {
      const { items } = await this.adapter.listDocuments(kb.id, { pageSize: 200 });
      for (const remote of items) {
        seen.add(remote.id);
        if (this.docsRepo.findByKnowledgeId(remote.id)) continue;
        await this.docsRepo.save(this.mirroredDoc(kb.id, remote, actor));
        created += 1;
      }
    }
    if (prune && typeof this.docsRepo.remove === 'function') {
      for (const doc of this.docsRepo.all()) {
        if (doc.flags && doc.flags.mirrored && !seen.has(doc.knowledgeId)) {
          await this.docsRepo.remove(doc.id);
          removed += 1;
        }
      }
    }
    return { skipped: false, created, removed };
  }

  /** 镜像记录：只复制适配器已声明的事实，不推断审核结论、不伪造「待审核/已通过」。 */
  mirroredDoc(kbId, remote, actor) {
    const stateByParse = { completed: 'analyzing', failed: 'parse_failed', cancelled: 'parse_failed' };
    return {
      id: newDocId(),
      kbId,
      targetKbId: null,
      knowledgeId: remote.id,
      title: remote.title || '未命名',
      sourceType: 'file',
      sourceRef: {},
      uploader: { name: (actor && actor.name) || '演示数据（内置）', role: (actor && actor.role) || 'operator' },
      state: stateByParse[remote.parseStatus] || 'parsing',
      createdAt: remote.createdAt || this.isoNow(),
      updatedAt: this.isoNow(),
      remote: this.snapshot(remote),
      analysis: null,
      review: null,
      reviewHistory: [],
      ingest: null,
      flags: {
        parseStartedAudited: false,
        parseCompletedAudited: false,
        parseFailedAudited: false,
        resubmitPending: false,
        mirrored: true,
      },
      schemaVersion: 1,
    };
  }

  async retryParse(id, actor) {
    const doc = this.getOrThrow(id);
    if (doc.state !== 'parse_failed') {
      stateMachine.rejectTransition(doc, 'retry:parse', { role: actor.role, limits: this.limits() });
    }
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'retry.parse',
        targetType: 'document',
        targetId: doc.id,
        note: '重新提交解析',
        detail: { knowledgeId: doc.knowledgeId, reviewInvalidated: Boolean(doc.review) },
      },
      async () => {
        await this.adapter.reparse(doc.knowledgeId);
        if (doc.review) {
          doc.reviewHistory = [
            ...(doc.reviewHistory || []),
            { ...doc.review, supersededAt: this.isoNow(), supersededBy: 'reparse' },
          ];
          doc.review = null;
        }
        doc.state = 'parsing';
        doc.analysis = null;
        doc.flags = {
          parseStartedAudited: false,
          parseCompletedAudited: false,
          parseFailedAudited: false,
          resubmitPending: false,
        };
        doc.updatedAt = this.isoNow();
        await this.docsRepo.save(doc);
        return { value: await this.view(doc.id, actor), detail: { to: 'parsing' } };
      },
    );
  }

  // ---------- 入库 ----------

  async submitIngest(id, actor, { scenario } = {}) {
    const doc = this.getOrThrow(id);
    if (doc.state === 'ingesting') {
      throw new AppError('E_INVALID_TRANSITION', {
        message: '该文档正在入库，请勿重复提交',
        hint: '请等待当前任务结束',
        detail: { currentState: 'ingesting', taskId: doc.ingest && doc.ingest.taskId },
      });
    }
    if (!['approved', 'ingest_failed'].includes(doc.state)) {
      stateMachine.rejectTransition(doc, 'ingest', { role: actor.role, limits: this.limits() });
    }
    if (actor.role !== 'admin') {
      throw new AppError('E_ROLE_FORBIDDEN', { detail: { action: 'ingest', required: 'admin' } });
    }
    if (!doc.remote || doc.remote.parseStatus !== 'completed') {
      throw new AppError('E_PARSE_NOT_COMPLETED', { detail: { parseStatus: doc.remote && doc.remote.parseStatus } });
    }
    const targetKbId = doc.targetKbId || (await this.kbService.effectiveProductionKbId(doc.kbId).catch(() => null));
    const check = await this.kbService.checkTarget({ sourceKbId: doc.kbId, targetKbId });
    if (!check.ok) {
      throw new AppError('E_NO_INGEST_TARGET', {
        message: `没有合法的入库目标库：${check.reason}`,
        detail: { reason: check.reason, targetKbId: targetKbId || null },
      });
    }
    const overlay = this.kbsRepo.get(doc.kbId) || {};
    const mode = overlay.moveMode || 'reuse_vectors';
    const fromFailed = doc.state === 'ingest_failed';

    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: fromFailed ? 'retry.ingest' : 'ingest.submit',
        targetType: 'document',
        targetId: doc.id,
        note: `移入正式库 ${targetKbId}（${mode}）`,
        detail: { from: doc.state, targetKbId, mode, knowledgeId: doc.knowledgeId },
      },
      async () => {
        const task = await this.adapter.moveDocuments({
          sourceKbId: doc.kbId,
          targetKbId,
          knowledgeIds: [doc.knowledgeId],
          mode,
          scenario,
        });
        doc.state = 'ingesting';
        doc.targetKbId = targetKbId;
        doc.ingest = {
          taskId: task.id,
          targetKbId,
          mode,
          status: task.status,
          progress: task.progress,
          processed: task.processed,
          total: task.total,
          failed: task.failed,
          error: null,
          startedAt: this.isoNow(),
          completedAt: null,
          targetParsed: null,
          targetKnowledgeId: task.targetKnowledgeId || null,
          message: '已提交移动任务',
        };
        doc.updatedAt = this.isoNow();
        await this.docsRepo.save(doc);
        return { value: await this.view(doc.id, actor), detail: { taskId: task.id, targetKbId } };
      },
    );
  }

  /**
   * 目标库文档解析状态（D4：只有「同一篇文档」的证据才能确认已入库）。
   * 绝不按标题/文件名猜：拿不到可归属的证据就诚实返回 parsed:null。
   */
  async checkTargetParsed(doc) {
    const targetKbId = doc.ingest && doc.ingest.targetKbId;
    const targetKnowledgeId = (doc.ingest && doc.ingest.targetKnowledgeId) || null;

    // ① 有目标侧 id：只认它，且必须同时在目标库 + 解析完成
    if (targetKbId && targetKnowledgeId) {
      try {
        const target = await this.adapter.getDocument(targetKnowledgeId);
        if (target.kbId && target.kbId !== targetKbId) {
          return { parsed: false, parseStatus: target.parseStatus, reason: 'not_in_target' };
        }
        return { parsed: target.parseStatus === 'completed', parseStatus: target.parseStatus, reason: null };
      } catch (e) {
        if (e.code === 'E_NOT_FOUND_404') return { parsed: null, parseStatus: null, reason: 'not_visible_in_target' };
        return { parsed: null, parseStatus: null, reason: e.code || 'lookup_failed' };
      }
    }

    // ② 源 id 仍可读（mock / reuse_vectors 未改 id 的场景）：沿用原有 kbId 校验
    //    没有目标库 id 就无从判断「这份文档在目标库里」，不能把源文档当已入库（D4）
    if (!targetKbId) return { parsed: null, parseStatus: null, reason: 'no_target_kb' };
    try {
      const remote = await this.adapter.getDocument(doc.knowledgeId);
      if (targetKbId && remote.kbId && remote.kbId !== targetKbId) {
        return { parsed: false, parseStatus: remote.parseStatus, reason: 'not_in_target' };
      }
      return { parsed: remote.parseStatus === 'completed', parseStatus: remote.parseStatus, reason: null };
    } catch (e) {
      // ③ 源已不可见且没有目标侧 id → 无法确认（不得按标题猜，K-2）
      if (e.code === 'E_NOT_FOUND_404') return { parsed: null, parseStatus: null, reason: 'not_visible_in_target' };
      return { parsed: null, parseStatus: null, reason: e.code || 'lookup_failed' };
    }
  }

  async pollIngest(id, actor) {
    const doc = this.getOrThrow(id);
    if (doc.state !== 'ingesting' || !doc.ingest || !doc.ingest.taskId) return doc;
    const task = await this.adapter.getMoveProgress(doc.ingest.taskId);
    doc.ingest.status = task.status;
    doc.ingest.progress = task.progress;
    doc.ingest.processed = task.processed;
    doc.ingest.total = task.total;
    doc.ingest.failed = task.failed;
    doc.ingest.error = task.error || null;
    // 目标侧 id 可能晚于提交时才由上游给出：每次轮询都同步（只认显式 target_knowledge_id）
    if (task.targetKnowledgeId) doc.ingest.targetKnowledgeId = task.targetKnowledgeId;

    if (task.status === 'failed') {
      doc.state = 'ingest_failed';
      doc.ingest.message = `入库失败：${task.error || '未知原因'}`;
      doc.updatedAt = this.isoNow();
      await this.docsRepo.save(doc);
      await this.audit.record({
        actor: actor.name,
        role: actor.role,
        action: 'ingest.failed',
        targetType: 'document',
        targetId: doc.id,
        result: 'failed',
        note: task.error || '',
        detail: { taskId: task.id, failed: task.failed, total: task.total },
      });
      return doc;
    }

    if (task.status === 'completed') {
      const res = await this.checkTargetParsed(doc);
      doc.ingest.targetParsed = res.parsed;
      doc.ingest.targetParseStatus = res.parseStatus || null;
      if (res.parsed === true) {
        doc.state = 'confirmed';
        doc.ingest.completedAt = this.isoNow();
        doc.ingest.message = '已入库';
        doc.updatedAt = this.isoNow();
        await this.docsRepo.save(doc);
        await this.audit.record({
          actor: actor.name,
          role: actor.role,
          action: 'ingest.done',
          targetType: 'document',
          targetId: doc.id,
          note: `已移入正式库 ${doc.ingest.targetKbId}`,
          detail: { taskId: task.id, targetKbId: doc.ingest.targetKbId, targetParseStatus: res.parseStatus },
        });
        return doc;
      }
      // 只有「目标库内同一篇文档仍在解析」才可以对外说“已移入正式库”；其余情况（核对到的文档
      // 不在目标库 / 根本取不到目标侧证据）不得宣称已移入，否则是误导性进度说明（N-1、R-02 #4）。
      doc.ingest.message =
        res.reason === 'not_in_target'
          ? '移动任务已完成，但核对到的文档不在目标库（可能仍在源库），暂不计入已入库。请到 WeKnora 确认移动结果后重新轮询。'
          : res.parsed === false
            ? '已移入正式库，目标库解析中（暂不计入已入库）'
            : res.reason === 'not_visible_in_target'
              ? '移动任务已完成，但目标库中找不到同一文档（源文档已不可见），暂不计入已入库。请到 WeKnora 确认后重新轮询。'
              : `移动任务已完成，但无法确认目标库文档解析状态（${res.reason || '未知'}），暂不计入已入库`;
      doc.updatedAt = this.isoNow();
      await this.docsRepo.save(doc);
      return doc;
    }

    doc.updatedAt = this.isoNow();
    await this.docsRepo.save(doc);
    return doc;
  }

  async ingestView(id, actor) {
    const doc = this.getOrThrow(id);
    const task = doc.ingest
      ? {
          taskId: doc.ingest.taskId,
          status: doc.ingest.status,
          progress: doc.ingest.progress,
          processed: doc.ingest.processed,
          total: doc.ingest.total,
          failed: doc.ingest.failed,
          error: doc.ingest.error,
        }
      : null;
    // 状态为 ingesting 时顺带推进一次（页面轮询即可推进，不依赖服务端定时器）
    if (doc.state === 'ingesting') {
      await this.pollIngest(id, actor);
    }
    const fresh = this.getOrThrow(id);
    return {
      state: fresh.state,
      stateLabel: stateMachine.stateLabel(fresh.state),
      taskId: fresh.ingest ? fresh.ingest.taskId : null,
      status: fresh.ingest ? fresh.ingest.status : null,
      progress: fresh.ingest ? fresh.ingest.progress : 0,
      processed: fresh.ingest ? fresh.ingest.processed : 0,
      total: fresh.ingest ? fresh.ingest.total : 0,
      failed: fresh.ingest ? fresh.ingest.failed : 0,
      error: fresh.ingest ? fresh.ingest.error : null,
      targetKbId: fresh.ingest ? fresh.ingest.targetKbId : null,
      targetParsed: fresh.ingest ? fresh.ingest.targetParsed : null,
      targetParseStatus: fresh.ingest ? fresh.ingest.targetParseStatus || null : null,
      confirmed: fresh.state === 'confirmed',
      message: fresh.ingest ? fresh.ingest.message : null,
      progressSnapshot: task,
    };
  }

  async chunks(id, { page = 1, pageSize = 20, chunkType } = {}) {
    const doc = this.getOrThrow(id);
    const parseStatus = doc.remote ? doc.remote.parseStatus : null;
    if (parseStatus !== 'completed') {
      return {
        items: [],
        total: 0,
        page: 1,
        pageSize,
        notReady: true,
        message:
          parseStatus === 'failed'
            ? '解析失败，暂无可查看的分块；请重新解析后查看'
            : '解析完成后可查看分块',
      };
    }
    const res = await this.adapter.listChunks(doc.knowledgeId, { page, pageSize: Math.min(pageSize, 100), chunkType });
    return {
      items: res.items.map((c) => ({
        id: c.id,
        index: c.index,
        type: c.type,
        length: c.length,
        isEnabled: c.isEnabled,
        indexStatus: c.indexStatus,
        preview: c.content.slice(0, 200),
        content: c.content,
      })),
      total: res.total,
      page,
      pageSize,
      notReady: false,
      empty: res.total === 0,
      message: res.total === 0 ? '解析完成但没有任何分块（R1 阻断项），请重新解析或联系上传者' : null,
    };
  }

  async analysisOf(id) {
    const doc = this.getOrThrow(id);
    const snap = this.analysisRepo.get(doc.knowledgeId);
    if (!snap) {
      throw new AppError('E_NOT_FOUND', {
        message: '尚未生成初步分析',
        hint: '请等待解析完成或点击“重新分析”',
        detail: { docId: doc.id, analysisStatus: doc.analysis ? doc.analysis.status : null },
      });
    }
    return snap;
  }
}

module.exports = { DocumentService, fetchChunks };
