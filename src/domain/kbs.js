'use strict';

const { AppError } = require('./errors');

class KbService {
  constructor({ configRepo, kbsRepo, docsRepo, adapter, audit }) {
    this.configRepo = configRepo;
    this.kbsRepo = kbsRepo;
    this.docsRepo = docsRepo;
    this.adapter = adapter;
    this.audit = audit;
  }

  async effectiveProductionKbId(kbId) {
    const overlay = this.kbsRepo.get(kbId);
    if (overlay && overlay.productionKbId) return overlay.productionKbId;
    const remote = await this.adapter.getKb(kbId).catch(() => null);
    return (remote && remote.productionKbId) || null;
  }

  /**
   * 入库目标合法性（design.md §6.5）——UI 与 PUT 校验共用同一实现。
   * @returns {{ok:true, target:object}|{ok:false, reason:string, code:string}}
   */
  async checkTarget({ sourceKbId, targetKbId }) {
    if (!targetKbId) {
      return { ok: false, code: 'E_NO_INGEST_TARGET', reason: '尚未配置正式库（productionKbId 为空）' };
    }
    if (targetKbId === sourceKbId) {
      return { ok: false, code: 'E_NO_INGEST_TARGET', reason: '目标库不能是源库自身' };
    }
    let kbs;
    try {
      kbs = await this.adapter.listKbs();
    } catch (e) {
      if (e.code === 'E_CAPABILITY_UNSUPPORTED') {
        return { ok: false, code: 'E_NO_INGEST_TARGET', reason: '该实例不支持知识库访问，无法确认入库目标' };
      }
      throw e;
    }
    const source = kbs.find((k) => k.id === sourceKbId);
    const target = kbs.find((k) => k.id === targetKbId);
    if (!source) return { ok: false, code: 'E_NO_INGEST_TARGET', reason: '源知识库不存在（可能已被删除）' };
    if (!target) return { ok: false, code: 'E_NO_INGEST_TARGET', reason: '目标库不存在' };
    if (target.type !== source.type) {
      return { ok: false, code: 'E_NO_INGEST_TARGET', reason: `目标库类型（${target.type}）与源库（${source.type}）不一致` };
    }
    let moveTargets;
    try {
      moveTargets = await this.adapter.listMoveTargets(sourceKbId);
    } catch (e) {
      if (e.code === 'E_CAPABILITY_UNSUPPORTED') {
        return {
          ok: false,
          code: 'E_NO_INGEST_TARGET',
          reason: '该 WeKnora 实例/版本不提供 move-targets，无法确认入库目标合法性',
        };
      }
      throw e;
    }
    if (!moveTargets.some((k) => k.id === targetKbId)) {
      return {
        ok: false,
        code: 'E_NO_INGEST_TARGET',
        reason: '目标库不在 move-targets 中：embedding 模型与源库不一致，或该库为临时库',
      };
    }
    return { ok: true, target };
  }

  async list() {
    const remoteKbs = await this.adapter.listKbs();
    const items = [];
    for (const kb of remoteKbs) {
      const overlay = this.kbsRepo.get(kb.id) || {};
      const productionKbId = overlay.productionKbId || kb.productionKbId || null;
      let targetName = null;
      if (productionKbId) {
        const target = remoteKbs.find((k) => k.id === productionKbId);
        targetName = target ? target.name : '(目标库不存在)';
      }
      items.push({
        id: kb.id,
        name: kb.name,
        description: kb.description,
        type: kb.type,
        embeddingModelId: kb.embeddingModelId,
        // U-2：卡片计数只取本地台账，保证「卡片数 = 列表条数」；远端数量单独暴露便于排障
        documentCount: this.docsRepo.countByKb(kb.id),
        remoteDocumentCount: kb.documentCount === undefined ? null : kb.documentCount,
        awaitingReviewCount: this.docsRepo.awaitingByKb(kb.id),
        productionKbId,
        productionKbName: targetName,
        updatedAt: kb.updatedAt,
        source: this.adapter.source,
      });
    }
    return items;
  }

  async get(kbId) {
    const items = await this.list();
    const kb = items.find((k) => k.id === kbId);
    if (!kb) throw new AppError('E_NOT_FOUND', { message: '找不到该知识库', hint: '请返回知识库列表刷新后重试' });
    return kb;
  }

  async create({ name, description, type, embeddingModelId }, actor) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new AppError('E_VALIDATION', { message: '知识库名称必填', detail: { field: 'name' } });
    if (trimmed.length > 80) throw new AppError('E_VALIDATION', { message: '知识库名称不能超过 80 个字符', detail: { field: 'name' } });
    if (description && String(description).length > 500) {
      throw new AppError('E_VALIDATION', { message: '描述不能超过 500 个字符', detail: { field: 'description' } });
    }
    const kbType = type || 'document';
    if (!['document', 'faq', 'wiki'].includes(kbType)) {
      throw new AppError('E_VALIDATION', { message: '知识库类型必须是 document / faq / wiki' });
    }
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'kb.create',
        targetType: 'kb',
        targetId: null,
        note: trimmed,
        detail: { name: trimmed, type: kbType },
      },
      async () => {
        const kb = await this.adapter.createKb({ name: trimmed, description, type: kbType, embeddingModelId });
        await this.kbsRepo.save(kb.id, { kbId: kb.id });
        return { value: kb, detail: { kbId: kb.id } };
      },
    );
  }

  async update(kbId, { productionKbId, moveMode, description }, actor) {
    const current = await this.get(kbId);
    if (productionKbId !== undefined && productionKbId !== null && productionKbId !== '') {
      const check = await this.checkTarget({ sourceKbId: kbId, targetKbId: productionKbId });
      if (!check.ok) {
        throw new AppError('E_VALIDATION', {
          message: `入库目标不合法：${check.reason}`,
          detail: { productionKbId, reason: check.reason },
        });
      }
    }
    return this.audit.withAction(
      {
        actor: actor.name,
        role: actor.role,
        action: 'kb.update_target',
        targetType: 'kb',
        targetId: kbId,
        note: productionKbId ? `设置入库目标：${productionKbId}` : '清除入库目标',
        detail: { from: current.productionKbId, to: productionKbId || null },
      },
      async () => {
        await this.kbsRepo.save(kbId, {
          kbId,
          productionKbId: productionKbId || null,
          moveMode: moveMode || 'reuse_vectors',
          description: description !== undefined ? description : current.description,
        });
        return { value: await this.get(kbId), detail: { productionKbId: productionKbId || null } };
      },
    );
  }

  async moveTargets(kbId) {
    const targets = await this.adapter.listMoveTargets(kbId);
    const configuredId = await this.effectiveProductionKbId(kbId);
    return targets.map((kb) => ({
      id: kb.id,
      name: kb.name,
      type: kb.type,
      embeddingModelId: kb.embeddingModelId,
      selected: kb.id === configuredId,
    }));
  }
}

module.exports = { KbService };
