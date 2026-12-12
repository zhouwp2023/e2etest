'use strict';

/**
 * 缺陷复现探针（零依赖，可复跑）：node scripts/repro-defects.js
 *
 * 逐项打印 B-1 / B-2 / M-1 / M-2 / M-3 / U-1 / U-2 的**真实观测**，用于「修复前 → 修复后」对照。
 * 不写仓库内文件：数据目录用系统临时目录；结束后清理。
 * 不声称看过浏览器：U-1 用 CSS 级联求值（见 scripts/css-cascade.js 的能力边界）。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/server');
const { DocumentService } = require('../src/domain/documents');
const { AppError, normalizeError } = require('../src/domain/errors');
const { assertDocumentContract } = require('../src/adapters/shape');
const cascade = require('./css-cascade');

const ADMIN = { name: '探针管理员', role: 'admin' };
const REVIEWER = { name: '探针审核', role: 'reviewer' };
const OPERATOR = { name: '探针运营', role: 'operator' };

function line(label, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  process.stdout.write(`${label} | ${text}\n`);
}

function section(title) {
  process.stdout.write(`\n=== ${title} ===\n`);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weknora-repro-'));
  const app = await createApp({
    env: { LOG_LEVEL: 'silent', MOCK_STAGE_MS: '40', WEKNORA_DATA_DIR: dir },
  });
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;

  const headers = (actor) => ({
    'x-operator-name': encodeURIComponent(actor.name),
    'x-operator-role': actor.role,
  });

  async function api(method, p, options = {}) {
    const init = { method, headers: headers(options.actor || ADMIN) };
    if (options.form) init.body = options.form;
    else if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (options.extraHeaders) Object.assign(init.headers, options.extraHeaders);
    const res = await fetch(base + p, init);
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json, data: json && json.data, error: json && json.error };
  }

  function fileForm(fileName, content) {
    const fd = new FormData();
    fd.append('file', new Blob([Buffer.from(content, 'utf8')], { type: 'text/plain' }), fileName);
    return fd;
  }

  const actions = (doc) => (doc && doc.allowedActions ? doc.allowedActions.map((a) => `${a.action}:${a.enabled}`) : null);

  try {
    // ---------------- U-2 ----------------
    section('U-2 mock 卡片计数 vs 列表条数');
    const cards = await api('GET', '/api/knowledge-bases', { actor: OPERATOR });
    const demo = (cards.data && cards.data.items || []).find((k) => k.id === 'kb_demo1') || {};
    const list0 = await api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
    line('卡片 kb_demo1.documentCount', demo.documentCount);
    line('remoteDocumentCount', demo.remoteDocumentCount === undefined ? '(字段不存在)' : demo.remoteDocumentCount);
    line('列表 total', list0.data && list0.data.total);
    line('列表可见种子 doc_ok', Boolean((list0.data.items || []).find((d) => d.knowledgeId === 'doc_ok')));

    // ---------------- B-1 ----------------
    section('B-1 低覆盖率文档能否退回/拒绝（approve 必须仍 422）');
    const mk = await api('POST', '/api/knowledge-bases/kb_demo1/documents/markdown', {
      actor: OPERATOR,
      extraHeaders: { 'x-mock-scenario': 'huge_chunks' },
      body: { title: `探针-巨量-${Date.now()}.md`, content: '# 巨量\n正文', status: 'publish' },
    });
    let b1doc = mk.data || {};
    if (b1doc.id) {
      await api('POST', '/api/mock/advance', { body: { docId: b1doc.id, steps: 6 }, actor: OPERATOR });
      const r = await api('POST', `/api/documents/${b1doc.id}/refresh`, { actor: OPERATOR });
      b1doc = r.data || {};
      line('state / analysis.status', `${b1doc.state} / ${b1doc.analysis && b1doc.analysis.status}`);
      line('coverage', b1doc.analysis && b1doc.analysis.coverage);
      line('allowedActions(operator)', actions(b1doc));
      const reviewerView = await api('GET', `/api/documents/${b1doc.id}`, { actor: REVIEWER });
      line('allowedActions(reviewer)', actions(reviewerView.data));
      const note = '覆盖率仅 20%，请补充资料后重传';

      // approve 必须先观察（仍是 422），再做 return/reject
      const approve = await api('POST', `/api/documents/${b1doc.id}/review`, { actor: REVIEWER, body: { decision: 'approve', note: '' } });
      line('review approve', `${approve.status} ${(approve.error && approve.error.code) || ''}`);
      const ret = await api('POST', `/api/documents/${b1doc.id}/review`, { actor: REVIEWER, body: { decision: 'return', note } });
      line('review return', `${ret.status} ${(ret.error && ret.error.code) || ''} state=${ret.data ? ret.data.state : '-'}`);

      const mk2 = await api('POST', '/api/knowledge-bases/kb_demo1/documents/markdown', {
        actor: OPERATOR,
        extraHeaders: { 'x-mock-scenario': 'huge_chunks' },
        body: { title: `探针-巨量-拒绝-${Date.now()}.md`, content: '# 巨量2\n正文', status: 'publish' },
      });
      const b1doc2 = mk2.data || {};
      if (b1doc2.id) {
        await api('POST', '/api/mock/advance', { body: { docId: b1doc2.id, steps: 6 }, actor: OPERATOR });
        await api('POST', `/api/documents/${b1doc2.id}/refresh`, { actor: OPERATOR });
        const rej = await api('POST', `/api/documents/${b1doc2.id}/review`, { actor: REVIEWER, body: { decision: 'reject', note } });
        line('review reject', `${rej.status} ${(rej.error && rej.error.code) || ''} state=${rej.data ? rej.data.state : '-'}`);
      }

      for (const id of [b1doc.id, b1doc2.id].filter(Boolean)) {
        const audit = await api('GET', `/api/audit?docId=${id}&view=raw&pageSize=200`, { actor: ADMIN });
        const reviewAudits = ((audit.data && audit.data.items) || [])
          .filter((i) => i.action.startsWith('review.'))
          .map((i) => `${i.action}(from=${i.detail && i.detail.from})`);
        line(`review 审计 ${id}`, reviewAudits);
      }
    }

    // ---------------- M-1 ----------------
    section('M-1 operator 的 resubmit：allowedActions 与真实响应是否一致');
    const up = await api('POST', '/api/knowledge-bases/kb_demo1/documents/file', {
      actor: OPERATOR,
      form: fileForm(`探针-M1-${Date.now()}.txt`, '知识库入库审核演示文本。'),
    });
    const m1id = up.data && up.data.id;
    if (m1id) {
      await api('POST', '/api/mock/advance', { body: { docId: m1id, steps: 99 }, actor: OPERATOR });
      await api('POST', `/api/documents/${m1id}/refresh`, { actor: OPERATOR });
      const ret = await api('POST', `/api/documents/${m1id}/review`, {
        actor: REVIEWER,
        body: { decision: 'return', note: '第三章格式错乱，请重新导出后重传' },
      });
      line('reviewer return', `${ret.status} state=${ret.data && ret.data.state}`);
      const opView = await api('GET', `/api/documents/${m1id}`, { actor: OPERATOR });
      line('operator allowedActions', actions(opView.data));
      const resubmit = await api('POST', `/api/documents/${m1id}/review`, {
        actor: OPERATOR,
        body: { decision: 'resubmit', note: '已按意见重做' },
      });
      line('operator resubmit', `${resubmit.status} ${(resubmit.error && resubmit.error.code) || ''} state=${resubmit.data ? resubmit.data.state : '-'}`);
    }

    // ---------------- M-2 ----------------
    section('M-2 远端已完成，列表是否自动反映（不做手动 refresh）');
    const up2 = await api('POST', '/api/knowledge-bases/kb_demo1/documents/file', {
      actor: OPERATOR,
      form: fileForm(`探针-M2-${Date.now()}.txt`, '列表轮询演示文本。'),
    });
    const m2id = up2.data && up2.data.id;
    if (m2id) {
      await api('POST', '/api/mock/advance', { body: { docId: m2id, steps: 99 }, actor: OPERATOR });
      // 直接问适配器（远端真相），避免被本地快照误导
      const local = app.docsRepo.get(m2id);
      const remoteTruth = await app.runtime.adapter.getDocument(local.knowledgeId);
      line('远端 parseStatus（适配器直读）', remoteTruth.parseStatus);
      const listBefore = await api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
      const row = (listBefore.data.items || []).find((d) => d.id === m2id) || {};
      line('列表中的 state/parseStatus（未见轮询）', `${row.state} / ${row.parseStatus}`);
      const bulk = await api('POST', '/api/documents/refresh', { actor: OPERATOR, body: { kbId: 'kb_demo1' } });
      line('POST /api/documents/refresh', `${bulk.status} ${(bulk.error && bulk.error.code) || JSON.stringify(bulk.data)}`);
      const listAfter = await api('GET', '/api/knowledge-bases/kb_demo1/documents?pageSize=100', { actor: OPERATOR });
      const row2 = (listAfter.data.items || []).find((d) => d.id === m2id) || {};
      line('批量刷新后的 state/parseStatus', `${row2.state} / ${row2.parseStatus}`);
      const single = await api('POST', `/api/documents/${m2id}/refresh`, { actor: OPERATOR });
      line('单篇 refresh 后的 state', single.data && single.data.state);
    }

    // ---------------- B-2（模块级）----------------
    section('B-2 同名不同 id 的文档是否被当成已入库');
    const docs = [];
    const audits = [];
    const configRepo = {
      get: () => ({ limits: { fetchCapChunks: 200, riskCapCoverage: 80, approveCoverageMin: 50, stallAfterMs: 600000, maxUploadBytes: 20971520 } }),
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
    const audit = { record: async (entry) => audits.push(entry), withAction: async (meta, fn) => (await fn()).value };
    const service = new DocumentService({
      configRepo,
      docsRepo,
      analysisRepo: { save: async () => {} },
      kbsRepo: { get: () => null },
      kbService: { effectiveProductionKbId: async () => null, checkTarget: async () => ({ ok: true }) },
      adapter: {
        source: 'stub',
        async getDocument() {
          throw new AppError('E_NOT_FOUND_404', { detail: { knowledgeId: 'kn_src' } });
        },
        async listDocuments() {
          return { items: [{ id: 'kn_other', title: '同名文档.txt', fileName: '同名文档.txt', parseStatus: 'completed' }], total: 1 };
        },
        async getMoveProgress() {
          return { id: 'mv1', status: 'completed', progress: 100, total: 1, processed: 1, failed: 0 };
        },
      },
      audit,
    });
    const b2doc = {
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
    docs.push(b2doc);
    line('checkTargetParsed', await service.checkTargetParsed(b2doc));
    await service.pollIngest('doc_b2', ADMIN);
    line('pollIngest 后 state / targetParsed', `${b2doc.state} / ${b2doc.ingest.targetParsed}`);
    line('是否写入 ingest.done', audits.some((a) => a.action === 'ingest.done'));
    line('ingest.message', b2doc.ingest.message);

    // ---------------- M-3（模块级）----------------
    section('M-3 契约违例的错误码归一');
    let original = null;
    let raw = null;
    try {
      assertDocumentContract({ file_name: 'x.txt' });
    } catch (e) {
      original = e;
      raw = normalizeError(e);
    }
    line('原始异常 name/code', `${original && original.name} / ${original && original.code}`);
    line('归一后 name/code', `${raw && raw.name} / ${raw && raw.code}`);
    line('HTTP 状态', raw && raw.http);
    line('detail', raw && raw.detail);
    const unexpected = normalizeError(new Error('boom-secret-like-value'));
    line('未预期异常归一', `${unexpected.code} ${unexpected.http} detail=${JSON.stringify(unexpected.detail)}`);

    // ---------------- U-1（CSS 级联求值）----------------
    section('U-1 hidden 元素的 display 计算值（无浏览器，按级联规则求值）');
    const publicDir = path.join(__dirname, '..', 'public');
    for (const item of cascade.inspectPublicStyles(publicDir)) {
      if (!item.found) {
        line(item.id, '(index.html 中未找到)');
        continue;
      }
      line(`#${item.id}（初始 hidden=${item.hidden}）`, `hidden→${item.displayWhenHidden} / visible→${item.displayWhenVisible}`);
    }
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  process.stderr.write(`探针执行失败：${(e && e.stack) || e}\n`);
  process.exitCode = 1;
});
