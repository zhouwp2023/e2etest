/* WeKnora 知识库构建管理后台 — 前端（无框架、无构建、无外部资源） */
(function () {
  'use strict';

  const C = window.COPY;
  const app = document.getElementById('app');
  const banner = document.getElementById('banner');
  const modeBadge = document.getElementById('modeBadge');
  const connPill = document.getElementById('connPill');
  const toastWrap = document.getElementById('toastWrap');
  const modalMask = document.getElementById('modalMask');
  const modalTitle = document.getElementById('modalTitle');
  const modalBody = document.getElementById('modalBody');
  const modalConfirm = document.getElementById('modalConfirm');
  const nav = document.getElementById('nav');
  const sidebar = document.getElementById('sidebar');
  const sidebarNote = document.getElementById('sidebarNote');

  const S = {
    identity: { name: '', role: 'admin' },
    config: null,
    route: { name: 'kb', params: {}, query: {} },
    data: {},
    diag: null,
    uploadQueue: [],
    pollTimer: null,
    pollKey: null,
    polling: false,
    modal: null,
    busy: false,
  };

  // ---------------- 基础工具 ----------------

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtSize(bytes) {
    if (bytes == null) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function pct(ratio) {
    if (!Number.isFinite(ratio)) return '—';
    return `${Math.round(ratio * 10000) / 100}%`;
  }

  /** 文案插值：{name} 占位替换（copy.js 是普通对象，保持零依赖） */
  function fill(template, vars) {
    return String(template || '').replace(/\{(\w+)\}/g, (all, key) =>
      vars && vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : all,
    );
  }


  const ICONS = {
    uploaded: ['i-clock', 'info'],
    parsing: ['i-dot', 'info'],
    parse_failed: ['i-x', 'danger'],
    analyzing: ['i-dot', 'info'],
    awaiting_review: ['i-shield', 'warning'],
    returned: ['i-alert', 'warning'],
    approved: ['i-check', 'success'],
    rejected: ['i-lock', 'neutral'],
    ingesting: ['i-dot', 'success'],
    ingest_failed: ['i-alert', 'danger'],
    confirmed: ['i-check', 'success'],
  };

  const PARSE_ICONS = {
    pending: ['i-clock', 'info'],
    processing: ['i-dot', 'info'],
    finalizing: ['i-dot', 'info'],
    completed: ['i-check', 'success'],
    failed: ['i-x', 'danger'],
    cancelled: ['i-pause', 'neutral'],
    deleting: ['i-lock', 'neutral'],
  };

  function badge(kind, label, cls) {
    return `<span class="badge ${cls}"><svg class="icon"><use href="#${kind}"/></svg>${esc(label)}</span>`;
  }

  function stateBadge(state) {
    const map = ICONS[state] || ['i-help', 'neutral'];
    return badge(map[0], C.state[state] || '状态未知', map[1]);
  }

  function parseBadge(status) {
    const map = PARSE_ICONS[status] || ['i-help', 'neutral'];
    return badge(map[0], C.parseStatus[status] || '状态未知', map[1]);
  }

  function riskBadge(risk) {
    if (!risk) return badge('i-help', '未分析', 'muted');
    const cls = risk === 'high' ? 'danger' : risk === 'medium' ? 'warning' : 'success';
    const icon = risk === 'high' ? 'i-alert' : risk === 'medium' ? 'i-alert' : 'i-check';
    return badge(icon, C.risk[risk] || risk, cls);
  }

  function iconBtn(label) {
    return `<span class="btn-reason">${esc(label)}</span>`;
  }

  function emptyBlock(key, actionHtml, actionHref) {
    const e = C.empty[key];
    const action = actionHref
      ? `<a class="btn btn-primary" href="${esc(actionHref)}">${esc(e.action)}</a>`
      : `<button class="btn btn-primary" type="button" ${actionHtml || ''}>${esc(e.action)}</button>`;
    return `<div class="empty">
      <div class="empty-icon"><svg class="icon"><use href="#i-db"/></svg></div>
      <h3>${esc(e.title)}</h3>
      <p>${esc(e.desc)}</p>
      ${action}
    </div>`;
  }

  function errorBlock(err) {
    const d = (err && err.detail) || {};
    const desc = err ? err.message : '请求失败';
    const hint = d.hint || '';
    const code = d.code || '';
    return `<div class="errblock">
      <div class="e-head"><svg class="icon"><use href="#i-alert"/></svg>${esc(desc)}</div>
      <div class="e-body">${esc(hint || '该区块暂时不可用，页面其它部分仍可继续使用。')}</div>
      <div class="btn-row">
        <button class="btn btn-secondary btn-sm" type="button" data-action="reload">重试</button>
        ${code ? `<details><summary>详情</summary><div class="mono">${esc(code)}</div></details>` : ''}
      </div>
    </div>`;
  }

  function skeletonCards(n) {
    return `<div class="grid kb-grid">${Array.from({ length: n }).map(() => '<div class="skeleton card"></div>').join('')}</div>`;
  }

  function skeletonRows(n) {
    return `<div class="table-wrap" style="padding:12px">${Array.from({ length: n }).map(() => '<div class="skeleton row"></div>').join('')}</div>`;
  }

  function toast(message, kind) {
    const el = document.createElement('div');
    el.className = `toast ${kind || ''}`;
    el.textContent = message;
    toastWrap.appendChild(el);
    setTimeout(() => el.remove(), kind === 'error' ? 8000 : 4000);
  }

  // ---------------- API ----------------

  async function api(path, opts) {
    const options = opts || {};
    const headers = Object.assign({}, options.headers || {});
    headers['x-operator-name'] = encodeURIComponent(S.identity.name || '未命名');
    headers['x-operator-role'] = S.identity.role;
    let body;
    if (options.body instanceof FormData) {
      body = options.body;
    } else if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const res = await fetch(path, { method: options.method || 'GET', headers, body });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok || !json || json.ok === false) {
      const detail = (json && json.error) || {
        code: `E_HTTP_${res.status}`,
        message: `请求失败（HTTP ${res.status}）`,
        hint: '请稍后重试；若持续失败请查看服务端日志',
      };
      const err = new Error(detail.message || '请求失败');
      err.detail = detail;
      throw err;
    }
    return json.data;
  }

  // ---------------- 路由 ----------------

  function parseHash() {
    const raw = location.hash.replace(/^#/, '') || '/kb';
    const [pathPart, queryPart] = raw.split('?');
    const segs = pathPart.split('/').filter(Boolean);
    const query = {};
    new URLSearchParams(queryPart || '').forEach((v, k) => {
      query[k] = v;
    });
    if (segs[0] === 'connect') return { name: 'connect', params: {}, query };
    if (segs[0] === 'kb' && segs.length === 1) return { name: 'kbs', params: {}, query };
    if (segs[0] === 'kb' && segs[2] === 'upload') return { name: 'upload', params: { id: segs[1] }, query };
    if (segs[0] === 'kb' && segs[1]) return { name: 'kb', params: { id: segs[1] }, query };
    if (segs[0] === 'docs' && segs[1]) return { name: 'doc', params: { id: segs[1] }, query };
    if (segs[0] === 'docs') return { name: 'docs', params: {}, query };
    if (segs[0] === 'audit') return { name: 'audit', params: {}, query };
    return { name: 'kbs', params: {}, query };
  }

  function setActiveNav(name) {
    const map = { connect: 'connect', kbs: 'kb', kb: 'kb', upload: 'kb', docs: 'docs', doc: 'docs', audit: 'audit' };
    const active = map[name] || 'kb';
    nav.querySelectorAll('a').forEach((a) => {
      a.classList.toggle('active', a.dataset.nav === active);
    });
  }

  function titleOf(route) {
    switch (route.name) {
      case 'connect': return '连接 WeKnora';
      case 'kbs': return '知识库';
      case 'kb': return '知识库详情';
      case 'upload': return '上传文档';
      case 'docs': return '文档';
      case 'doc': return '文档详情';
      case 'audit': return '审计日志';
      default: return C.product;
    }
  }

  // ---------------- 视图：连接 ----------------

  function renderShellState() {
    const cfg = S.config;
    if (!cfg) return;
    modeBadge.hidden = false;
    modeBadge.textContent = cfg.mode === 'mock' ? C.demoBadge : C.realBadge;
    modeBadge.className = `mode-badge${cfg.mode === 'mock' ? '' : ' real'}`;

    connPill.hidden = false;
    if (!cfg.configured) {
      connPill.className = 'conn-pill bad';
      connPill.textContent = '未配置连接';
    } else if (cfg.lastProbe && cfg.lastProbe.connected === false) {
      connPill.className = 'conn-pill bad';
      connPill.textContent = '连接失败';
    } else {
      connPill.className = 'conn-pill ok';
      connPill.textContent = cfg.mode === 'mock' ? '演示数据可用' : '已连接';
    }

    const notes = [];
    if (cfg.mode === 'mock') notes.push('当前为演示模式：数据为内置示例。');
    if (!cfg.configured) notes.push('尚未配置连接。');
    if (!S.identity.name) notes.push('请在顶栏填写操作人姓名。');
    sidebarNote.innerHTML = notes.map((n) => `<div>${esc(n)}</div>`).join('');

    if (!cfg.configured) {
      banner.hidden = false;
      banner.className = 'banner';
      banner.innerHTML = `<svg class="icon"><use href="#i-alert"/></svg><span class="grow">尚未配置 WeKnora 连接：知识库、上传等入口不可用。请先填写实例地址与 API Key，或确认使用演示模式。</span><a class="btn btn-secondary btn-sm" href="#/connect">去配置</a>`;
    } else if (cfg.mode === 'mock') {
      banner.hidden = false;
      banner.className = 'banner info';
      banner.innerHTML = `<svg class="icon"><use href="#i-dot"/></svg><span class="grow">${esc(C.watermark)}${esc(C.hints.identityLimit)}</span><a class="btn btn-secondary btn-sm" href="#/connect">切换模式</a>`;
    } else {
      banner.hidden = true;
      banner.innerHTML = '';
    }
  }

  async function viewConnect() {
    const cfg = await api('/api/config');
    S.config = cfg;
    renderShellState();
    const isAdmin = S.identity.role === 'admin';
    const disabled = isAdmin ? '' : 'disabled';
    const diag = S.diag;
    const cap = cfg.capabilities || {};
    const capRows = [
      ['move', '确认入库（move）'],
      ['moveTargets', '入库目标（move-targets）'],
      ['reparse', '重新解析（reparse）'],
    ]
      .map(([k, label]) => {
        const v = cap[k];
        const text = v === true ? '可用' : v === false ? '不可用' : '未探测';
        const cls = v === true ? 'success' : v === false ? 'danger' : 'neutral';
        return `<li><span class="d-name">${esc(label)}</span><span class="d-status">${badge('i-plug', text, cls)}</span><span class="d-advice">${v === false ? '该能力不可用时会禁用相应功能并说明原因（不伪造成功）' : ''}</span></li>`;
      })
      .join('');

    return `
      <div class="page-head">
        <div>
          <h1>连接 WeKnora</h1>
          <p>需要两样东西：实例地址、API Key。凭据只保存在本机服务端，页面仅回显后 4 位。</p>
        </div>
        <div class="head-actions">
          <a class="btn btn-secondary" href="#/kb">进入知识库</a>
          <button class="btn btn-primary" type="button" data-action="test-config" ${disabled}>测试连接</button>
        </div>
      </div>
      ${isAdmin ? '' : `<div class="note warn"><svg class="icon"><use href="#i-lock"/></svg><div>当前角色为${esc(C.roles[S.identity.role])}：可以查看连接配置（掩码），但不能修改。保存与测试需要 Admin。</div></div>`}
      <div class="grid cols-2" style="margin-top:16px">
        <div class="card">
          <div class="card-head"><h2>连接信息</h2></div>
          <form id="configForm" autocomplete="off">
            <div class="field">
              <label for="cfgEndpoint">实例地址 <span class="req">*</span></label>
              <input id="cfgEndpoint" name="endpoint" type="text" placeholder="http://192.168.1.10:8080" value="${esc(cfg.endpoint)}" ${disabled}>
              <div class="help">含协议、不含 <code>/api/v1</code>（系统会自动追加）。</div>
            </div>
            <div class="field">
              <label for="cfgAuthMode">认证方式</label>
              <select id="cfgAuthMode" name="authMode" ${disabled}>
                <option value="apiKey" ${cfg.authMode === 'apiKey' ? 'selected' : ''}>API Key（X-API-Key）</option>
                <option value="bearer" ${cfg.authMode === 'bearer' ? 'selected' : ''}>Bearer Token</option>
              </select>
            </div>
            <div class="field">
              <label for="cfgCredential">API Key</label>
              <input id="cfgCredential" name="credential" type="password" placeholder="${cfg.credentialMasked || '粘贴 API Key'}" ${disabled}>
              <div class="help">当前：${esc(cfg.credentialMasked || '未配置')}（来源：${esc(cfg.credentialSource)}）。留空表示不修改。</div>
            </div>
            <div class="field">
              <label for="cfgTenant">空间标识（可选）</label>
              <input id="cfgTenant" name="tenantId" type="text" placeholder="平台级 Key 需要 X-Tenant-ID" value="${esc(cfg.tenantId)}" ${disabled}>
            </div>
            <div class="field">
              <label>模式</label>
              <div class="segmented" id="cfgMode">
                <button type="button" data-mode="mock" class="${cfg.mode === 'mock' ? 'active' : ''}" ${disabled}>演示数据（mock）</button>
                <button type="button" data-mode="real" class="${cfg.mode === 'real' ? 'active' : ''}" ${disabled}>真实实例（real）</button>
              </div>
              <div class="help">演示模式使用内置示例数据，不需要 WeKnora 实例；真实模式会连接上面填写的地址。</div>
            </div>
            <div class="btn-row">
              <button class="btn btn-primary" type="submit" ${disabled}>保存配置</button>
              <span class="btn-reason">当前操作人：${esc(S.identity.name || '未填写')}（${esc(C.roles[S.identity.role])}）</span>
            </div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><h2>连接诊断</h2><span class="grow"></span>${cfg.lastProbe ? `<span class="cell-sub">上次探测 ${esc(fmtTime(cfg.lastProbe.at))}</span>` : ''}</div>
          ${diag ? diagHtml(diag) : `<div class="note neutral"><svg class="icon"><use href="#i-plug"/></svg><div>点击“测试连接”后会逐项显示：地址语法 → DNS/建连 → TLS → HTTP 可达 → 鉴权 → 权限范围 → 能力探测。</div></div>`}
          <div class="card-head" style="margin-top:20px"><h3>能力状态</h3></div>
          <ul class="diag">${capRows}</ul>
          ${cfg.mode === 'real'
            ? (cfg.lastProbe && cfg.lastProbe.connected === false
              ? `<div class="note danger" style="margin-top:12px"><svg class="icon"><use href="#i-x"/></svg><div>最近一次真实实例探测失败，知识库/上传操作会返回上游错误；请查看上方诊断后重试。</div></div>`
              : `<div class="note info" style="margin-top:12px"><svg class="icon"><use href="#i-check"/></svg><div>当前为真实实例：知识库、文档、审核与入库动作直接调用远端，不写入内置示例数据。</div></div>`)
            : `<div class="note warn" style="margin-top:12px"><svg class="icon"><use href="#i-alert"/></svg><div>${esc(C.hints.noRealInstance)}</div></div>`}
        </div>
      </div>`;
  }

  function diagHtml(diag) {
    const items = (diag.checks || [])
      .map((c) => {
        const cls = c.status === 'pass' ? 'success' : c.status === 'fail' ? 'danger' : 'neutral';
        const label = c.status === 'pass' ? '通过' : c.status === 'fail' ? '失败' : '跳过';
        return `<li>
          <span class="d-name">${esc(c.label || c.id)}</span>
          <span class="d-status">${badge(c.status === 'pass' ? 'i-check' : c.status === 'fail' ? 'i-x' : 'i-pause', label, cls)}</span>
          <span class="d-advice">${esc(c.advice || '')}${c.code ? ` <span class="mono">${esc(c.code)}</span>` : ''}</span>
        </li>`;
      })
      .join('');
    const head = diag.connected
      ? `<div class="note info"><svg class="icon"><use href="#i-check"/></svg><div>连接成功：可访问 ${esc(diag.kbCount == null ? '—' : diag.kbCount)} 个知识库，耗时 ${esc(diag.latencyMs || 0)}ms。</div></div>`
      : `<div class="note danger"><svg class="icon"><use href="#i-x"/></svg><div>连接失败：请按下表逐项排查；失败项不会显示为网络错误。</div></div>`;
    return `${head}<ul class="diag">${items}</ul>`;
  }

  // ---------------- 视图：知识库列表 ----------------

  async function viewKbs() {
    const res = await api('/api/knowledge-bases');
    S.config = S.config || (await api('/api/config'));
    renderShellState();
    const kbs = res.items || [];
    const isAdmin = S.identity.role === 'admin';
    const cards = kbs
      .map((kb) => {
        const targetBar = kb.productionKbId
          ? `<div class="target-bar ok"><svg class="icon"><use href="#i-check"/></svg><span class="grow">入库目标：${esc(kb.productionKbName || kb.productionKbId)}</span></div>`
          : `<a class="target-bar" href="#/kb/${encodeURIComponent(kb.id)}?tab=settings"><svg class="icon"><use href="#i-alert"/></svg><span class="grow">未配置入库目标 → 无法入库</span><svg class="icon"><use href="#i-chevron"/></svg></a>`;
        const typeNote = kb.type !== 'document' ? `<span class="badge muted">本后台不支持该类型构建</span>` : '';
        // U-2：远端与台账数量不一致时显式提示（真实模式常见），避免「卡片有、列表空」无人知晓
        const remoteCount = kb.remoteDocumentCount;
        const countLabel = remoteCount != null && remoteCount !== kb.documentCount
          ? `文档 ${esc(kb.documentCount)} · 远端 ${esc(remoteCount)}`
          : `文档 ${esc(kb.documentCount || 0)}`;
        const ledgerNote =
          remoteCount != null && remoteCount !== kb.documentCount
            ? `<div class="cell-sub">远端 ${esc(remoteCount)} 篇 · 台账 ${esc(kb.documentCount)} 篇；列表只显示后台跟踪的台账文档</div>`
            : '';
        return `<article class="kb-card">
          <div class="card-head" style="margin:0">
            <h3 title="${esc(kb.name)}">${esc(kb.name)}</h3>
            <span class="grow"></span>${typeNote}
          </div>
          <div class="desc">${esc(kb.description || '（无描述）')}</div>
          <div class="meta">
            <span>${countLabel}</span>
            <span>待审核 ${esc(kb.awaitingReviewCount || 0)}</span>
            <span>类型 ${esc(kb.type)}</span>
            <span>更新 ${esc(fmtTime(kb.updatedAt))}</span>
          </div>
          ${ledgerNote}
          ${targetBar}
          <div class="foot">
            <span class="grow"></span>
            <a class="btn btn-secondary btn-sm" href="#/kb/${encodeURIComponent(kb.id)}?tab=settings">设置</a>
            <a class="btn btn-primary btn-sm" href="#/kb/${encodeURIComponent(kb.id)}">进入</a>
          </div>
        </article>`;
      })
      .join('');

    const createForm = isAdmin
      ? `<div class="card">
          <div class="card-head"><h2>新建知识库</h2></div>
          <form id="kbForm">
            <div class="form-row">
              <div class="field"><label for="kbName">名称 <span class="req">*</span></label><input id="kbName" type="text" maxlength="80" required placeholder="例如：产品知识库（隔离库）"></div>
              <div class="field"><label for="kbType">类型</label><select id="kbType"><option value="document">document（可上传）</option><option value="faq">faq</option><option value="wiki">wiki</option></select></div>
            </div>
            <div class="field"><label for="kbDesc">描述</label><input id="kbDesc" type="text" maxlength="500" placeholder="可选，最多 500 字"></div>
            <div class="btn-row"><button class="btn btn-primary" type="submit">创建知识库</button><span class="btn-reason">创建需要 WeKnora 侧已配置 embedding 模型</span></div>
          </form>
        </div>`
      : `<div class="btn-row"><button class="btn btn-primary" type="button" disabled>新建知识库</button>${iconBtn('仅管理员可创建知识库')}</div>`;

    const emptyHtml = kbs.length === 0 ? emptyBlock('noKb', 'data-action="focus-create"') : cards;
    return `
      <div class="page-head">
        <div><h1>知识库</h1><p>上传进入隔离库；审核通过后由 Admin 确认入库到正式库。</p></div>
        <div class="head-actions">${createForm.includes('button type="submit"') ? '' : ''}<a class="btn btn-secondary" href="#/docs">查看全部文档</a></div>
      </div>
      ${kbs.length === 0 ? `<div class="card">${emptyHtml}</div>` : `<div class="grid kb-grid">${emptyHtml}</div>`}
      <div style="margin-top:24px">${createForm}</div>`;
  }

  // ---------------- 视图：知识库详情 ----------------

  async function viewKb(route) {
    const kbId = route.params.id;
    const tab = route.query.tab === 'settings' ? 'settings' : 'docs';
    S.config = S.config || (await api('/api/config'));
    renderShellState();
    const kbs = (await api('/api/knowledge-bases')).items || [];
    const kb = kbs.find((k) => k.id === kbId);
    if (!kb) {
      return `<div class="card">${errorBlock({ message: '找不到该知识库', detail: { hint: '可能已被删除或 Key 无权访问；请返回知识库列表刷新后重试', code: 'E_NOT_FOUND' } })}</div>`;
    }
    const isAdmin = S.identity.role === 'admin';
    const canUpload = kb.type === 'document';
    const targetBar = kb.productionKbId
      ? `<div class="target-bar ok"><svg class="icon"><use href="#i-check"/></svg><span class="grow">入库目标：${esc(kb.productionKbName || kb.productionKbId)}</span></div>`
      : `<a class="target-bar" href="#/kb/${encodeURIComponent(kb.id)}?tab=settings"><svg class="icon"><use href="#i-alert"/></svg><span class="grow">未配置入库目标 → 通过后无法入库</span><svg class="icon"><use href="#i-chevron"/></svg></a>`;

    const head = `
      <div class="page-head">
        <div>
          <p class="cell-sub" style="margin:0 0 4px"><a href="#/kb">知识库</a> › ${esc(kb.name)}</p>
          <h1>${esc(kb.name)}</h1>
          <p>${esc(kb.description || '（无描述）')} · 类型 ${esc(kb.type)} · embedding ${esc(kb.embeddingModelId || '—')}</p>
        </div>
        <div class="head-actions">
          ${canUpload ? `<a class="btn btn-primary" href="#/kb/${encodeURIComponent(kb.id)}/upload">上传文档</a>` : `<button class="btn btn-primary" type="button" disabled>上传文档</button>${iconBtn('faq/wiki 类型不支持本后台构建')}`}
        </div>
      </div>
      ${targetBar}
      <div class="tabs">
        <a href="#/kb/${encodeURIComponent(kb.id)}" class="${tab === 'docs' ? 'active' : ''}">文档</a>
        <a href="#/kb/${encodeURIComponent(kb.id)}?tab=settings" class="${tab === 'settings' ? 'active' : ''}">设置</a>
      </div>`;

    if (tab === 'settings') {
      let targets = [];
      let targetErr = null;
      try {
        targets = (await api(`/api/knowledge-bases/${encodeURIComponent(kb.id)}/move-targets`)).items || [];
      } catch (e) {
        targetErr = e;
      }
      const options = targets
        .map((t) => `<option value="${esc(t.id)}" ${t.id === kb.productionKbId ? 'selected' : ''}>${esc(t.name)}（${esc(t.type)} · ${esc(t.embeddingModelId || '—')}）</option>`)
        .join('');
      return `${head}
        <div class="card">
          <div class="card-head"><h2>入库目标映射</h2></div>
          ${targetErr ? errorBlock(targetErr) : ''}
          <div class="kv" style="margin-bottom:16px">
            <dt>库名</dt><dd>${esc(kb.name)}</dd>
            <dt>类型</dt><dd>${esc(kb.type)}</dd>
            <dt>embedding 模型</dt><dd>${esc(kb.embeddingModelId || '—')} <span class="cell-sub">（有文档后不可更改）</span></dd>
            <dt>当前目标</dt><dd>${kb.productionKbId ? esc(kb.productionKbName || kb.productionKbId) : '未配置正式库'}</dd>
          </div>
          <form id="targetForm">
            <div class="field">
              <label for="prodKb">正式库（productionKbId）</label>
              <select id="prodKb" ${isAdmin ? '' : 'disabled'}>
                <option value="">（未配置）</option>
                ${options}
              </select>
              <div class="help">只列出 move-targets 中与源库同类型、同 embedding 模型的库。${targets.length === 0 ? '当前没有可选目标：请在 WeKnora 侧确认存在同模型的正式库。' : ''}</div>
            </div>
            <div class="field">
              <label for="moveMode">默认入库方式</label>
              <select id="moveMode" ${isAdmin ? '' : 'disabled'}>
                <option value="reuse_vectors">复用向量（reuse_vectors）</option>
                <option value="reparse">目标库重新解析（reparse）</option>
              </select>
              <div class="help">reparse 时目标库会重新解析，完成前不计入“已入库”。</div>
            </div>
            <div class="btn-row">
              <button class="btn btn-primary" type="submit" ${isAdmin ? '' : 'disabled'}>保存</button>
              ${isAdmin ? '' : iconBtn('仅管理员可修改入库目标')}
            </div>
          </form>
        </div>`;
    }

    const stateFilter = route.query.state || '';
    let docsRes = { items: [], total: 0 };
    let listErr = null;
    try {
      const qs = new URLSearchParams();
      if (stateFilter) qs.set('state', stateFilter);
      qs.set('pageSize', '100');
      docsRes = await api(`/api/knowledge-bases/${encodeURIComponent(kb.id)}/documents?${qs.toString()}`);
    } catch (e) {
      listErr = e;
    }
    const docs = docsRes.items || [];
    S.docsList = docs;
    const quickFilters = [
      ['', '全部'],
      ['awaiting_review', '待审核'],
      ['parse_failed', '解析失败'],
      ['approved', '待入库'],
      ['confirmed', '已入库'],
    ]
      .map(
        ([value, label]) =>
          `<a class="btn btn-sm ${stateFilter === value ? 'btn-primary' : 'btn-secondary'}" href="#/kb/${encodeURIComponent(kb.id)}?${value ? `state=${value}` : ''}">${esc(label)}</a>`,
      )
      .join('');

    const rows = docs
      .map((d) => {
        const rowClass = d.parseStatus === 'failed' ? 'row-failed' : d.stalled ? (d.backlog ? 'row-backlog' : 'row-stalled') : '';
        const action =
          d.state === 'awaiting_review'
            ? `<a class="btn btn-primary btn-sm" href="#/docs/${encodeURIComponent(d.id)}?tab=review">去审核</a>`
            : d.state === 'parse_failed'
              ? `<a class="btn btn-secondary btn-sm" href="#/docs/${encodeURIComponent(d.id)}">重新解析</a>`
              : d.state === 'approved'
                ? `<a class="btn btn-primary btn-sm" href="#/docs/${encodeURIComponent(d.id)}?tab=review">确认入库</a>`
                : `<a class="btn btn-secondary btn-sm" href="#/docs/${encodeURIComponent(d.id)}">查看</a>`;
        return `<tr class="${rowClass}">
          <td data-label="标题"><a class="cell-title" href="#/docs/${encodeURIComponent(d.id)}">${esc(d.title)}</a><div class="cell-sub">${esc(C.source[d.sourceType] || d.sourceType)} · ${esc(d.uploader && d.uploader.name)}</div></td>
          <td data-label="阶段">${parseBadge(d.parseStatus)}${d.stalledLabel ? `<div class="cell-sub">${esc(d.stalledLabel)}</div>` : ''}</td>
          <td data-label="准入">${stateBadge(d.state)}</td>
          <td data-label="分块" class="num">${esc(d.chunkCount == null ? '—' : d.chunkCount)}</td>
          <td data-label="风险">${riskBadge(d.risk)}</td>
          <td data-label="更新" class="nowrap hide-md">${esc(fmtTime(d.updatedAt))}</td>
          <td data-label="操作" class="cell-actions">${action}</td>
        </tr>`;
      })
      .join('');

    const body = listErr
      ? errorBlock(listErr)
      : docs.length === 0
        ? `<div class="card">${stateFilter ? emptyBlock('filterNoDoc', '', `#/kb/${encodeURIComponent(kb.id)}`) : emptyBlock('noDoc', '', `#/kb/${encodeURIComponent(kb.id)}/upload`)}</div>`
        : `<div class="table-wrap"><table>
            <thead><tr><th>标题 / 来源</th><th>阶段（接入层）</th><th>准入（审核层）</th><th>分块</th><th>风险</th><th class="hide-md">更新</th><th>操作</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
          <div class="cell-sub" style="margin-top:8px">共 ${esc(docsRes.total)} 条（显示前 ${esclen(docs)} 条）</div>`;

    return `${head}
      <div class="filters">${quickFilters}<span class="grow"></span><button class="btn btn-secondary btn-sm" type="button" data-action="refresh-list">刷新状态</button></div>
      ${body}`;
  }

  function esclen(list) {
    return Array.isArray(list) ? list.length : 0;
  }

  // ---------------- 视图：上传 ----------------

  async function viewUpload(route) {
    const kbId = route.params.id;
    S.config = S.config || (await api('/api/config'));
    renderShellState();
    const kbs = (await api('/api/knowledge-bases')).items || [];
    const kb = kbs.find((k) => k.id === kbId);
    if (!kb) return `<div class="card">${errorBlock({ message: '找不到该知识库', detail: { hint: '请返回知识库列表刷新后重试', code: 'E_NOT_FOUND' } })}</div>`;
    const type = ['url', 'md'].includes(route.query.type) ? route.query.type : 'file';
    const cfg = S.config;
    const scenarioOptions = cfg.mode === 'mock'
      ? `<div class="field"><label for="upScenario">演示场景（仅 mock）</label>
          <select id="upScenario">
            <option value="happy">happy（正常）</option>
            <option value="parse_failed">parse_failed（解析失败）</option>
            <option value="stalled">stalled（解析停滞）</option>
            <option value="empty_doc">empty_doc（0 分块 R1）</option>
            <option value="garbled">garbled（乱码 R6）</option>
            <option value="over_cap_chunks">over_cap_chunks（覆盖率不足）</option>
            <option value="huge_chunks">huge_chunks（覆盖率 &lt; 50%）</option>
            <option value="long_chunk">long_chunk（超长分块）</option>
            <option value="duplicate">duplicate（重复 409）</option>
          </select>
          <div class="help">用它可以复现失败、停滞、阻断项与重复上传分支（不写真实实例）。</div>
        </div>`
      : '';

    const tabs = `
      <div class="tabs">
        <a href="#/kb/${encodeURIComponent(kbId)}/upload?type=file" class="${type === 'file' ? 'active' : ''}">文件上传</a>
        <a href="#/kb/${encodeURIComponent(kbId)}/upload?type=url" class="${type === 'url' ? 'active' : ''}">URL 导入</a>
        <a href="#/kb/${encodeURIComponent(kbId)}/upload?type=md" class="${type === 'md' ? 'active' : ''}">手工 Markdown</a>
      </div>`;

    const formFile = `
      <form id="uploadFileForm">
        <div class="field">
          <label for="upFiles">选择文件 <span class="req">*</span></label>
          <input id="upFiles" type="file" multiple>
          <div class="help">上限 ${esc(fmtSize(cfg.limits.maxUploadBytes))}（由配置 MAX_UPLOAD_BYTES 决定）。上传后自动进入解析流程。</div>
        </div>
        ${scenarioOptions}
        <div class="btn-row"><button class="btn btn-primary" type="submit">开始上传</button></div>
      </form>`;

    const formUrl = `
      <form id="uploadUrlForm">
        <div class="field"><label for="upUrl">URL <span class="req">*</span></label><input id="upUrl" type="url" placeholder="https://example.com/doc.md"><div class="help">必须为 http/https 地址；重复 URL 会返回“已存在”。</div></div>
        <div class="field"><label for="upUrlTitle">标题（可选）</label><input id="upUrlTitle" type="text" maxlength="200"></div>
        ${scenarioOptions}
        <div class="btn-row"><button class="btn btn-primary" type="submit">导入 URL</button></div>
      </form>`;

    const formMd = `
      <form id="uploadMdForm">
        <div class="field"><label for="upMdTitle">标题 <span class="req">*</span></label><input id="upMdTitle" type="text" maxlength="200" placeholder="例如：接口接入说明"></div>
        <div class="field">
          <label for="upMdContent">正文（Markdown） <span class="req">*</span></label>
          <textarea id="upMdContent" rows="12" placeholder="# 标题&#10;正文内容…"></textarea>
          <div class="counter" id="mdCounter">0/200000</div>
        </div>
        <div class="field">
          <label>状态</label>
          <div class="segmented" id="mdStatus">
            <button type="button" data-status="publish" class="active">发布（publish）</button>
            <button type="button" data-status="draft">草稿（draft）</button>
          </div>
          <div class="help" id="mdStatusHelp">草稿不参与检索，需发布后才进入解析。</div>
        </div>
        ${scenarioOptions}
        <div class="btn-row"><button class="btn btn-primary" type="submit">提交 Markdown</button></div>
      </form>`;

    return `
      <div class="page-head">
        <div>
          <p class="cell-sub" style="margin:0 0 4px"><a href="#/kb">知识库</a> › <a href="#/kb/${encodeURIComponent(kbId)}">${esc(kb.name)}</a> › 上传</p>
          <h1>上传文档</h1>
          <p>目标库：${esc(kb.name)}（隔离库）· 上传上限 ${esc(fmtSize(cfg.limits.maxUploadBytes))} · 审核通过后需 Admin 确认入库。</p>
        </div>
        <div class="head-actions"><a class="btn btn-secondary" href="#/kb/${encodeURIComponent(kbId)}">返回文档列表</a></div>
      </div>
      ${tabs}
      <div class="grid cols-2">
        <div class="card">${type === 'file' ? formFile : type === 'url' ? formUrl : formMd}</div>
        <div class="card">
          <div class="card-head"><h2>上传队列</h2></div>
          <div class="queue" id="uploadQueue">${S.uploadQueue.length ? '' : '<div class="cell-sub">尚未选择文件。逐条独立成败，一条失败不影响其他。</div>'}</div>
        </div>
      </div>`;
  }

  function renderUploadQueue() {
    const box = document.getElementById('uploadQueue');
    if (!box) return;
    if (S.uploadQueue.length === 0) {
      box.innerHTML = '<div class="cell-sub">尚未选择文件。逐条独立成败，一条失败不影响其他。</div>';
      return;
    }
    box.innerHTML = S.uploadQueue
      .map((item) => {
        const cls = item.status === '失败' ? 'danger' : item.status === '已存在' ? 'warning' : item.status === '已提交' ? 'success' : 'info';
        const link = item.id ? ` <a class="btn btn-ghost btn-sm" href="#/docs/${encodeURIComponent(item.id)}">查看</a>` : '';
        return `<div class="queue-item">
          <span class="q-name">${esc(item.name)}<div class="cell-sub">${esc(fmtSize(item.size))}${item.error ? ` · ${esc(item.error)}` : ''}</div></span>
          <span class="q-status">${badge(item.status === '失败' ? 'i-x' : item.status === '已存在' ? 'i-alert' : 'i-check', item.status, cls)}${link}</span>
        </div>`;
      })
      .join('');
  }

  // ---------------- 视图：文档列表（全局） ----------------

  async function viewDocs(route) {
    const qs = new URLSearchParams();
    if (route.query.state) qs.set('state', route.query.state);
    qs.set('pageSize', '100');
    const res = await api(`/api/documents?${qs.toString()}`);
    const docs = res.items || [];
    S.docsList = docs;

    const rows = docs
      .map(
        (d) => `<tr>
          <td data-label="标题"><a class="cell-title" href="#/docs/${encodeURIComponent(d.id)}">${esc(d.title)}</a><div class="cell-sub">${esc(C.source[d.sourceType] || d.sourceType)}</div></td>
          <td data-label="阶段">${parseBadge(d.parseStatus)}</td>
          <td data-label="准入">${stateBadge(d.state)}</td>
          <td data-label="风险">${riskBadge(d.risk)}</td>
          <td data-label="更新" class="nowrap hide-md">${esc(fmtTime(d.updatedAt))}</td>
          <td data-label="操作" class="cell-actions"><a class="btn btn-secondary btn-sm" href="#/docs/${encodeURIComponent(d.id)}">查看</a></td>
        </tr>`,
      )
      .join('');
    return `
      <div class="page-head"><div><h1>文档</h1><p>全部本地台账中的文档（${esc(res.total)} 篇）。</p></div>
        <div class="head-actions"><button class="btn btn-secondary btn-sm" type="button" data-action="refresh-list">刷新状态</button><a class="btn btn-secondary" href="#/audit">查看审计</a></div></div>
      ${docs.length === 0
        ? `<div class="card">${emptyBlock('noDocAll', '', '#/kb')}</div>`
        : `<div class="table-wrap"><table><thead><tr><th>标题</th><th>阶段</th><th>准入</th><th>风险</th><th class="hide-md">更新</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>`}`;
  }

  // ---------------- 视图：文档详情 ----------------

  async function viewDoc(route) {
    const docId = route.params.id;
    const tab = ['overview', 'chunks', 'analysis', 'review', 'audit'].includes(route.query.tab) ? route.query.tab : 'overview';
    S.config = S.config || (await api('/api/config'));
    renderShellState();
    const doc = await api(`/api/documents/${encodeURIComponent(docId)}`);
    S.doc = doc;

    const actions = doc.allowedActions || [];
    const reviewLock = doc.reviewLock;
    const lockMinutes = reviewLock ? Math.max(1, Math.ceil((reviewLock.remainingMs || 0) / 60000)) : 0;
    const claimBtns = doc.state === 'awaiting_review'
      ? `${doc.reviewClaimable ? '<button class="btn btn-secondary btn-sm" type="button" data-action="claim-review">领取审核</button>' : ''}
         ${doc.reviewReleasable ? `<button class="btn btn-secondary btn-sm" type="button" data-action="release-review" data-force="${reviewLock && !reviewLock.mine ? '1' : '0'}">${reviewLock && !reviewLock.mine ? '强制释放' : '释放领取'}</button>` : ''}`
      : '';
    const priority = ['approve', 'retry_parse', 'ingest', 'resubmit', 'reanalyze', 'refresh', 'poll'];
    const mainAction = priority.map((p) => actions.find((a) => a.action === p)).find(Boolean);
    const secondary = actions.filter((a) => a.action !== (mainAction && mainAction.action));

    const mainBtn = mainAction
      ? `<button class="btn ${mainAction.action === 'reject' ? 'btn-danger' : 'btn-primary'}" type="button"
           data-action="doc-action" data-kind="${esc(mainAction.action)}" ${mainAction.enabled === false ? 'disabled' : ''}>${esc(mainAction.label)}</button>
         ${mainAction.enabled === false && mainAction.reason ? iconBtn(mainAction.reason) : ''}`
      : '';

    const secondaryBtns = secondary
      .map(
        (a) =>
          `<button class="btn btn-secondary btn-sm" type="button" data-action="doc-action" data-kind="${esc(a.action)}" ${a.enabled === false ? 'disabled' : ''}>${esc(a.label)}</button>`,
      )
      .join('');

    const header = `
      <div class="doc-header">
        <div class="title-row">
          <h1>${esc(doc.title)}</h1>
          <div class="head-actions">${mainBtn}</div>
        </div>
        <div class="meta">
          <span>${esc(C.source[doc.sourceType] || doc.sourceType)}</span>
          <span>${esc(fmtSize(doc.sourceRef && doc.sourceRef.size))}</span>
          <span>上传人 ${esc(doc.uploader && doc.uploader.name)}</span>
          <span>上传于 ${esc(fmtTime(doc.createdAt))}</span>
          <span class="mono">${esc(doc.knowledgeId)}</span>
        </div>
        <div class="badges">
          <span class="cell-sub">阶段</span>${parseBadge(doc.parseStatus)}
          <span class="cell-sub">准入</span>${stateBadge(doc.state)}
          ${doc.analysis ? riskBadge(doc.analysis.risk) : riskBadge(null)}
          ${doc.analysis && doc.analysis.coverage ? badge('i-dot', `已分析 ${doc.analysis.coverage.fetched}/${doc.analysis.coverage.total}（${pct(doc.analysis.coverage.ratio)}）`, 'neutral') : ''}
          ${doc.stalled ? badge('i-alert', doc.stalledLabel || '疑似停滞', 'warning') : ''}
          ${reviewLock && reviewLock.active ? badge('i-lock', reviewLock.mine ? `审核中（你）· 剩余 ${lockMinutes} 分钟` : `审核中（${reviewLock.by}）· 剩余 ${lockMinutes} 分钟`, reviewLock.mine ? 'success' : 'warning') : ''}
        </div>
        ${(secondaryBtns || claimBtns) ? `<div class="btn-row" style="margin-top:10px">${secondaryBtns}${claimBtns}</div>` : ''}
        ${doc.errorMessage ? `<div class="note danger" style="margin-top:10px"><svg class="icon"><use href="#i-x"/></svg><div><strong>解析失败：</strong>${esc(doc.errorMessage)}</div></div>` : ''}
        ${doc.state === 'approved' && doc.targetError ? `<div class="note warn" style="margin-top:10px"><svg class="icon"><use href="#i-alert"/></svg><div>${esc(doc.targetError)}</div></div>` : ''}
        ${doc.state === 'approved' && !doc.targetError ? `<div class="note info" style="margin-top:10px"><svg class="icon"><use href="#i-check"/></svg><div>${esc(C.hints.approveNotIngest)} 目标库：${esc(doc.targetKbId || '—')}</div></div>` : ''}
        ${doc.state === 'ingesting' && doc.ingest ? `<div class="note info" style="margin-top:10px"><svg class="icon"><use href="#i-dot"/></svg><div>入库中：${esc(doc.ingest.message || '已提交移动任务')}（${esc(doc.ingest.progress || 0)}%）</div></div>` : ''}
      </div>`;

    const tabs = `
      <div class="tabs">
        <a href="#/docs/${encodeURIComponent(docId)}?tab=overview" class="${tab === 'overview' ? 'active' : ''}">概览</a>
        <a href="#/docs/${encodeURIComponent(docId)}?tab=chunks" class="${tab === 'chunks' ? 'active' : ''}">分块<span class="count">${esc(doc.chunkCount == null ? '' : doc.chunkCount)}</span></a>
        <a href="#/docs/${encodeURIComponent(docId)}?tab=analysis" class="${tab === 'analysis' ? 'active' : ''}">初步分析</a>
        <a href="#/docs/${encodeURIComponent(docId)}?tab=review" class="${tab === 'review' ? 'active' : ''}">审核</a>
        <a href="#/docs/${encodeURIComponent(docId)}?tab=audit" class="${tab === 'audit' ? 'active' : ''}">审计</a>
      </div>`;

    let body = '';
    if (tab === 'overview') body = overviewHtml(doc);
    if (tab === 'chunks') body = await chunksHtml(doc, route);
    if (tab === 'analysis') body = await analysisHtml(doc);
    if (tab === 'review') body = reviewHtml(doc);
    if (tab === 'audit') body = await docAuditHtml(doc);

    return `${header}${tabs}${body}`;
  }

  function overviewHtml(doc) {
    const a = doc.analysis || {};
    const cov = a.coverage || null;
    const metrics = `
      <div class="metrics">
        <div class="metric"><div class="m-label">分块数</div><div class="m-value">${esc(doc.chunkCount == null ? '—' : doc.chunkCount)}</div></div>
        <div class="metric"><div class="m-label">已分析 / 总数</div><div class="m-value">${esc(cov ? `${cov.fetched}/${cov.total}` : '—')}</div></div>
        <div class="metric"><div class="m-label">覆盖率</div><div class="m-value">${esc(cov ? pct(cov.ratio) : '—')}</div></div>
        <div class="metric"><div class="m-label">阻断项</div><div class="m-value">${esc(a.blockers || 0)}</div></div>
        <div class="metric"><div class="m-label">风险等级</div><div class="m-value">${esc(a.risk ? C.risk[a.risk] : '—')}</div></div>
      </div>`;

    const timeline = [
      ['提交上传', doc.createdAt, doc.parseStatus !== 'pending' || doc.state !== 'uploaded'],
      ['远端解析', doc.remote ? doc.remote.lastActivityAt : null, doc.parseStatus === 'completed'],
      ['初步分析', a.at, a.status === 'done'],
      ['人工审核', doc.review ? doc.review.at : null, Boolean(doc.review)],
      ['确认入库', doc.ingest ? doc.ingest.completedAt : null, doc.state === 'confirmed'],
    ]
      .map(([label, at, done]) => `<li><span class="d-name">${esc(label)}</span><span class="d-status">${badge(done ? 'i-check' : 'i-clock', done ? '已完成' : '待完成', done ? 'success' : 'neutral')}</span><span class="d-advice">${esc(at ? fmtTime(at) : '—')}</span></li>`)
      .join('');

    const nextHint =
      doc.state === 'parse_failed'
        ? '下一步：点击“重新解析”（会删除现有内容并重建）。'
        : doc.state === 'awaiting_review'
          ? '下一步：审核员在“审核”页签提交结论；通过后需 Admin 确认入库。'
          : doc.state === 'approved'
            ? `下一步：Admin 确认入库${doc.targetError ? '（当前无合法目标库，需先配置）' : ''}。`
            : doc.state === 'confirmed'
              ? '已入库：文档已移入正式库，隔离库不再保留副本。'
              : doc.state === 'rejected'
                ? '已拒绝：终态，可在审计中查看原因。'
                : doc.stalled
                  ? `疑似停滞：${doc.stalledLabel}。系统不会自动取消，可重试解析或联系实例管理员。`
                  : '正在自动推进：页面会按节奏轮询远端状态。';

    return `<div class="card"><div class="card-head"><h2>阶段与指标</h2></div>${metrics}
        <div class="note neutral" style="margin-top:12px"><svg class="icon"><use href="#i-chevron"/></svg><div>${esc(nextHint)}</div></div>
      </div>
      <div class="card"><div class="card-head"><h2>阶段时间线</h2></div><ul class="diag">${timeline}</ul></div>
      <div class="card"><div class="card-head"><h2>结论历史</h2></div>${
        (doc.reviewHistory || []).length === 0 && !doc.review
          ? '<div class="cell-sub">尚无审核结论。</div>'
          : `<ul class="diag">
              ${doc.review ? `<li><span class="d-name">${esc(C.actions[doc.review.conclusion] || doc.review.conclusion)}</span><span class="d-status">${badge('i-check', '生效中', 'success')}</span><span class="d-advice">${esc(doc.review.by && doc.review.by.name)} · ${esc(fmtTime(doc.review.at))} · ${esc(doc.review.note || '（无备注）')}${doc.review.selfReview ? ' · 自审' : ''}</span></li>` : ''}
              ${(doc.reviewHistory || [])
                .map(
                  (h) => `<li><span class="d-name">${esc(C.actions[h.conclusion] || h.conclusion)}</span><span class="d-status">${badge('i-pause', '已被覆盖', 'neutral')}</span><span class="d-advice">${esc(h.by && h.by.name)} · ${esc(fmtTime(h.at))} · ${esc(h.note || '（无备注）')}</span></li>`,
                )
                .join('')}
            </ul>`
      }</div>`;
  }

  async function chunksHtml(doc, route) {
    const page = Number(route.query.page || 1);
    let res;
    try {
      res = await api(`/api/documents/${encodeURIComponent(doc.id)}/chunks?page=${page}&pageSize=20`);
    } catch (e) {
      return errorBlock(e);
    }
    if (res.notReady) {
      return `<div class="card">${emptyBlock('chunkNotReady', `data-action="doc-action" data-kind="refresh"`)}</div>`;
    }
    if (res.empty) {
      return `<div class="card">${emptyBlock('chunkEmpty', `data-action="doc-action" data-kind="reanalyze"`)}</div>`;
    }
    const items = res.items
      .map(
        (c) => `<div class="chunk">
          <div class="c-head">
            <span class="mono">#${esc(c.index)}</span>
            ${badge('i-doc', c.type, 'neutral')}
            <span>${esc(c.length)} 字</span>
            <span>${c.isEnabled ? '已启用' : '已停用'}</span>
            <span>索引 ${esc(c.indexStatus)}</span>
            <span style="margin-left:auto"></span>
            <button class="btn btn-ghost btn-sm" type="button" data-action="toggle-chunk">展开/收起</button>
          </div>
          <div class="c-body">${esc(c.content)}</div>
        </div>`,
      )
      .join('');
    const totalPages = Math.max(1, Math.ceil(res.total / 20));
    return `<div class="card">
        <div class="card-head"><h2>分块列表</h2><span class="grow"></span><span class="cell-sub">共 ${esc(res.total)} 块 · 第 ${esc(page)}/${esc(totalPages)} 页</span></div>
        <div class="btn-row" style="margin-bottom:12px">
          ${page > 1 ? `<a class="btn btn-secondary btn-sm" href="#/docs/${encodeURIComponent(doc.id)}?tab=chunks&page=${page - 1}">上一页</a>` : ''}
          ${page < totalPages ? `<a class="btn btn-secondary btn-sm" href="#/docs/${encodeURIComponent(doc.id)}?tab=chunks&page=${page + 1}">下一页</a>` : ''}
        </div>
        ${items}
      </div>`;
  }

  async function analysisHtml(doc) {
    let snap;
    try {
      snap = await api(`/api/documents/${encodeURIComponent(doc.id)}/analysis`);
    } catch (e) {
      const failed = doc.analysis && doc.analysis.status === 'failed';
      return `<div class="card">${emptyBlock(failed ? 'analysisUnavailable' : 'analysisNone', `data-action="doc-action" data-kind="reanalyze"`)}</div>`;
    }
    const cov = snap.coverage || { fetched: 0, total: 0, ratio: 0 };
    const covLow = cov.ratio * 100 < 80;
    const rules = ['R1', 'R6', 'R3', 'R5', 'R9', 'R10']
      .map((r) => `<div class="cell-sub">${esc(r)} · ${esc(C.ruleTitles[r] || '')}</div>`)
      .join('');
    const findings = (snap.findings || [])
      .map(
        (f) => `<div class="finding ${esc(f.severity)}">
          <div class="f-head">
            ${badge(f.severity === 'blocker' ? 'i-alert' : f.severity === 'warning' ? 'i-alert' : 'i-dot', f.severity === 'blocker' ? '阻断项' : f.severity === 'warning' ? '警告' : '提示', f.severity === 'blocker' ? 'danger' : f.severity === 'warning' ? 'warning' : 'neutral')}
            <span>${esc(f.ruleId)} · ${esc(f.title)}</span>
            ${f.chunkRef && f.chunkRef.id ? `<a class="btn btn-ghost btn-sm" href="#/docs/${encodeURIComponent(doc.id)}?tab=chunks">定位分块 ${esc(f.chunkRef.index != null ? `#${f.chunkRef.index}` : '')}</a>` : ''}
          </div>
          <div class="f-evidence">${esc(JSON.stringify(f.evidence))}</div>
          <div class="f-action">建议动作：${esc(f.action || '')}</div>
        </div>`,
      )
      .join('');
    return `<div class="card">
        <div class="card-head"><h2>初步分析</h2><span class="grow"></span>${riskBadge(snap.risk)}
          ${badge('i-dot', `已分析 ${cov.fetched}/${cov.total}（${pct(cov.ratio)}）`, covLow ? 'warning' : 'neutral')}
          <span class="cell-sub">规则版本 ${esc(snap.analyzerVersion)} · ${esc(fmtTime(snap.analyzedAt))}</span>
        </div>
        ${covLow ? `<div class="note warn"><svg class="icon"><use href="#i-alert"/></svg><div>覆盖率 ${esc(pct(cov.ratio))} 低于 80%：风险最高只到“中”，且低于 ${esc(doc.limits ? doc.limits.approveCoverageMin : 50)}% 时禁止通过。请“重新分析”补拉分块。</div></div>` : ''}
        <div class="metrics" style="margin:12px 0">
          <div class="metric"><div class="m-label">分块总数</div><div class="m-value">${esc(snap.stats.chunkCount)}</div></div>
          <div class="metric"><div class="m-label">字符总数</div><div class="m-value">${esc(snap.stats.totalChars)}</div></div>
          <div class="metric"><div class="m-label">平均块长</div><div class="m-value">${esc(snap.stats.avgLen)}</div></div>
          <div class="metric"><div class="m-label">最大块长</div><div class="m-value">${esc(snap.stats.maxLen)}</div></div>
          <div class="metric"><div class="m-label">未就绪块</div><div class="m-value">${esc(snap.stats.notReadyCount)}</div></div>
          <div class="metric"><div class="m-label">重复占比</div><div class="m-value">${esc(pct(snap.stats.dupRatio))}</div></div>
        </div>
        ${(snap.findings || []).length === 0 ? '<div class="note info"><svg class="icon"><use href="#i-check"/></svg><div>没有发现问题：可以进入审核。</div></div>' : findings}
        <details style="margin-top:12px"><summary class="cell-sub">规则口径（阈值可配，结果确定性）</summary>${rules}</details>
      </div>`;
  }

  /** 审核页的阶段/原因文案：按 analysis.status 区分，低覆盖率时给可执行动作（R-07） */
  function reviewHint(doc, canReview) {
    const a = doc.analysis || null;
    const cov = (a && a.coverage) || null;
    const min = doc.limits ? doc.limits.approveCoverageMin : 50;
    if (doc.state === 'parse_failed') return C.review.parseFailed;
    if (a && a.status === 'failed') return fill(C.review.analysisFailed, { code: a.error || 'E_INTERNAL' });
    if (a && a.status === 'partial' && cov) {
      return fill(canReview ? C.review.coverageLow : C.review.reviewerOnly, {
        fetched: cov.fetched,
        total: cov.total,
        pct: pct(cov.ratio),
        min,
      });
    }
    if (!a) return ['uploaded', 'parsing', 'analyzing'].includes(doc.state) ? C.review.analysisRunning : null;
    return null;
  }

  function reviewHtml(doc) {
    const actions = doc.allowedActions || [];
    const has = (k) => actions.some((a) => a.action === k);
    const approve = actions.find((a) => a.action === 'approve');
    const canReview = has('approve') || has('return') || has('reject') || has('resubmit');
    const hint = reviewHint(doc, canReview);
    if (!canReview) {
      const stageHint =
        hint ||
        (doc.state === 'approved'
          ? '已通过，等待 Admin 确认入库。'
          : doc.state === 'confirmed'
            ? '已入库，审核已完成。'
            : doc.state === 'rejected'
              ? '已拒绝（终态）。'
              : C.review.notReady);
      return `<div class="card">${emptyBlock('reviewNotReady', '', `#/docs/${encodeURIComponent(doc.id)}?tab=overview`)}<div class="note neutral"><svg class="icon"><use href="#i-shield"/></svg><div>${esc(stageHint)}</div></div></div>`;
    }
    const a = doc.analysis || {};
    const hintNote = hint
      ? `<div class="note ${a.status === 'partial' || a.status === 'failed' ? 'warn' : 'neutral'}" style="margin-top:12px"><svg class="icon"><use href="#i-alert"/></svg><div>${esc(hint)}</div></div>`
      : '';
    return `${hintNote}<div class="grid cols-2">
      <div class="card">
        <div class="card-head"><h2>决策材料</h2></div>
        <div class="kv">
          <dt>风险 / 阻断</dt><dd>${esc(a.risk ? C.risk[a.risk] : '—')} / ${esc(a.blockers || 0)} 个${a.blockerRules && a.blockerRules.length ? `（${esc(a.blockerRules.join('、'))}）` : ''}</dd>
          <dt>覆盖率</dt><dd>${esc(a.coverage ? `${a.coverage.fetched}/${a.coverage.total}（${pct(a.coverage.ratio)}）` : '—')}</dd>
          <dt>分块数</dt><dd>${esc(doc.chunkCount == null ? '—' : doc.chunkCount)}</dd>
          <dt>上传人</dt><dd>${esc(doc.uploader && doc.uploader.name)}</dd>
          <dt>历史结论</dt><dd>${(doc.reviewHistory || []).length ? esc(`${doc.reviewHistory.length} 条（已被覆盖）`) : '无'}</dd>
        </div>
        ${reviewLock && reviewLock.active ? `<div class="note ${reviewLock.mine ? 'info' : 'warn'}" style="margin-top:12px"><svg class="icon"><use href="#i-${reviewLock.mine ? 'check' : 'lock'}"/></svg><div>${reviewLock.mine ? `你已领取这篇文档，剩余 ${lockMinutes} 分钟；其他人只能查看。` : `这篇文档由 ${esc(reviewLock.by)} 领取，剩余 ${lockMinutes} 分钟；你当前只能查看，不能提交结论。`}</div></div>` : ''}
        ${doc.targetError ? `<div class="note warn" style="margin-top:12px"><svg class="icon"><use href="#i-alert"/></svg><div>${esc(doc.targetError)}——通过不受影响，但无法入库。</div></div>` : ''}
        ${approve && approve.enabled === false ? `<div class="note warn" style="margin-top:12px"><svg class="icon"><use href="#i-alert"/></svg><div>“通过”当前不可用：${esc(approve.reason || '')}</div></div>` : ''}
        <div class="note info" style="margin-top:12px"><svg class="icon"><use href="#i-shield"/></svg><div>${esc(C.hints.approveNotIngest)}</div></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>审核结论</h2></div>
        <div class="field">
          <label for="reviewNote">说明（退回 / 拒绝必填，至少 10 字）</label>
          <textarea id="reviewNote" rows="4" placeholder="例如：第三章表格错乱，请重新导出后重传"></textarea>
          <div class="counter" id="reviewNoteCounter">当前 0 字</div>
        </div>
        <div class="field">
          <label for="reviewRemark">备注（可选，随结论写入审计）</label>
          <input id="reviewRemark" type="text" maxlength="200" placeholder="补充说明（可选）">
        </div>
        <div class="btn-row">
          ${approve ? `<button class="btn btn-primary" type="button" data-action="doc-action" data-kind="approve" ${approve.enabled === false ? 'disabled' : ''}>通过</button>` : ''}
          ${has('return') ? '<button class="btn btn-secondary" type="button" data-action="doc-action" data-kind="return">退回</button>' : ''}
          ${has('reject') ? '<button class="btn btn-danger" type="button" data-action="doc-action" data-kind="reject">拒绝</button>' : ''}
          ${has('resubmit') ? '<button class="btn btn-primary" type="button" data-action="doc-action" data-kind="resubmit">重新提交审核</button>' : ''}
        </div>
        ${approve && approve.enabled === false && approve.reason ? iconBtn(approve.reason) : ''}
      </div>
    </div>`;
  }

  async function docAuditHtml(doc) {
    const res = await api(`/api/audit?docId=${encodeURIComponent(doc.id)}&view=latest&pageSize=100`);
    const rows = (res.items || [])
      .map(
        (r) => `<tr>
          <td data-label="时间" class="nowrap">${esc(fmtTime(r.at))}</td>
          <td data-label="操作人">${esc(r.actor)}<div class="cell-sub">${esc(C.roles[r.role] || r.role)}</div></td>
          <td data-label="动作">${esc(r.action)}</td>
          <td data-label="结果">${badge(r.result === 'success' ? 'i-check' : r.result === 'denied' ? 'i-lock' : 'i-x', r.result === 'success' ? '成功' : r.result === 'denied' ? '被拒绝' : '失败', r.result === 'success' ? 'success' : r.result === 'denied' ? 'warning' : 'danger')}</td>
          <td data-label="来源">${esc(r.source === 'mock' ? '演示' : '真实')}</td>
          <td data-label="备注">${esc(r.note || '')}</td>
        </tr>`,
      )
      .join('');
    if (!rows) return `<div class="card">${emptyBlock('auditNone', '', '#/audit')}</div>`;
    return `<div class="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>结果</th><th>来源</th><th>备注</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // ---------------- 视图：审计 ----------------

  async function viewAudit(route) {
    const qs = new URLSearchParams();
    if (route.query.docId) qs.set('docId', route.query.docId);
    if (route.query.action) qs.set('action', route.query.action);
    qs.set('pageSize', '100');
    const res = await api(`/api/audit?${qs.toString()}`);
    const rows = (res.items || [])
      .map(
        (r) => `<tr>
          <td data-label="时间" class="nowrap">${esc(fmtTime(r.at))}</td>
          <td data-label="操作人">${esc(r.actor)}<div class="cell-sub">${esc(C.roles[r.role] || r.role)}</div></td>
          <td data-label="动作">${esc(r.action)}</td>
          <td data-label="对象">${r.targetId ? `<a class="mono" href="#/docs/${encodeURIComponent(r.targetId)}">${esc(r.targetId)}</a>` : '—'}</td>
          <td data-label="结果">${badge(r.result === 'success' ? 'i-check' : r.result === 'denied' ? 'i-lock' : 'i-x', r.result === 'success' ? '成功' : r.result === 'denied' ? '被拒绝' : '失败', r.result === 'success' ? 'success' : r.result === 'denied' ? 'warning' : 'danger')}</td>
          <td data-label="来源">${esc(r.source === 'mock' ? '演示' : '真实')}</td>
          <td data-label="备注">${esc(r.note || '')}</td>
        </tr>`,
      )
      .join('');
    const actions = ['', 'upload.file', 'upload.url', 'upload.markdown', 'parse.completed', 'analysis.done', 'review.approve', 'review.return', 'review.reject', 'review.reanalyze', 'review.resubmit', 'ingest.submit', 'ingest.done', 'ingest.failed', 'retry.parse', 'retry.ingest', 'state.reconcile', 'role.denied', 'config.change', 'mode.change', 'kb.create', 'kb.update_target'];
    return `
      <div class="page-head"><div><h1>审计日志</h1><p>append-only：只追加、不可修改或删除。共 ${esc(res.total)} 条${res.scope === 'self' ? '（仅本人参与）' : ''}。</p></div></div>
      ${res.scope === 'self' ? `<div class="note neutral"><svg class="icon"><use href="#i-lock"/></svg><div>${esc(res.scopeNote || '')}</div></div>` : ''}
      <form class="filters" id="auditFilterForm" style="margin-top:12px">
        <input type="text" id="auditDocId" placeholder="按文档 ID 过滤" value="${esc(route.query.docId || '')}">
        <select id="auditAction">
          ${actions.map((a) => `<option value="${esc(a)}" ${route.query.action === a ? 'selected' : ''}>${esc(a || '全部动作')}</option>`).join('')}
        </select>
        <button class="btn btn-secondary" type="submit">筛选</button>
        <a class="btn btn-ghost" href="#/audit">清除</a>
      </form>
      ${rows
        ? `<div class="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>结果</th><th>来源</th><th>备注</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<div class="card">${emptyBlock(route.query.docId || route.query.action ? 'auditFiltered' : 'auditNone', '', '#/audit')}</div>`}`;
  }

  // ---------------- 渲染与轮询 ----------------

  const VIEWS = { connect: viewConnect, kbs: viewKbs, kb: viewKb, upload: viewUpload, docs: viewDocs, doc: viewDoc, audit: viewAudit };

  async function render(opts) {
    const options = opts || {};
    stopPolling();
    const route = parseHash();
    S.route = route;
    setActiveNav(route.name);
    document.getElementById('topbarTitle').textContent = titleOf(route);
    sidebar.classList.remove('open');
    // 轮询重绘不走骨架屏：否则每 3 秒整页闪一次（N-2）
    if (options.skeleton !== false) app.innerHTML = skeletonRows(6);
    try {
      const html = await VIEWS[route.name](route);
      app.innerHTML = html;
      renderUploadQueue();
      bindCounters();
      maybePoll(route);
    } catch (e) {
      app.innerHTML = `<div class="card">${errorBlock(e)}</div>`;
      if (e.detail && e.detail.code === 'E_IDENTITY_REQUIRED') {
        banner.hidden = false;
        banner.className = 'banner danger';
        banner.innerHTML = `<svg class="icon"><use href="#i-lock"/></svg><span class="grow">${esc(C.errors.E_IDENTITY_REQUIRED)}</span>`;
      }
    }
  }

  function bindCounters() {
    const note = document.getElementById('reviewNote');
    const counter = document.getElementById('reviewNoteCounter');
    if (note && counter) {
      const update = () => {
        const n = note.value.trim().length;
        counter.textContent = `当前 ${n} 字${n > 0 && n < 10 ? '（至少 10 字）' : ''}`;
        counter.className = `counter${n > 0 && n < 10 ? ' over' : ''}`;
      };
      note.addEventListener('input', update);
      update();
    }
    const md = document.getElementById('upMdContent');
    const mdCounter = document.getElementById('mdCounter');
    if (md && mdCounter) {
      const update = () => {
        const n = md.value.length;
        mdCounter.textContent = `${n}/200000`;
        mdCounter.className = `counter${n > 200000 ? ' over' : ''}`;
      };
      md.addEventListener('input', update);
      update();
    }
  }

  function maybePoll(route) {
    // 列表页（库内/全局）：只对「还值得自动推进」的文档自动刷新（M-2）。
    // 判定由服务端 `autoAdvance` 给出，前后端不各写一套：分析已产出的 analyzing、任务已终态的
    // ingesting、远端已冻结/排队中的 parsing 都不再轮询，否则轮询永不收敛并放大审计（N-2）。
    if (route.name === 'kb' || route.name === 'docs') {
      const docs = S.docsList || [];
      const inflight = docs.filter((d) => d.autoAdvance);
      if (!inflight.length) return;
      if (document.hidden) return;
      const interval = inflight.some((d) => d.stalled) ? 10000 : 3000;
      const kbId = route.name === 'kb' ? route.params.id : null;
      S.pollKey = `${route.name}:${kbId || 'all'}`;
      S.pollTimer = setInterval(async () => {
        if (document.hidden) {
          stopPolling();
          return;
        }
        if (S.modal || S.busy || S.polling) return;
        S.polling = true;
        try {
          await api('/api/documents/refresh', { method: 'POST', body: kbId ? { kbId } : {} });
          await render({ skeleton: false });
        } catch (e) {
          stopPolling();
          toast(e.message || '轮询失败，已暂停自动刷新', 'error');
        } finally {
          S.polling = false;
        }
      }, interval);
      return;
    }

    const doc = S.doc;
    if (route.name !== 'doc' || !doc) return;
    if (S.modal) return;
    // 分析已产出（partial/failed）或移动任务已终态时，refresh 不会带来新进展，停止自动轮询
    if (doc.autoAdvance === false) return;
    let interval = 0;
    if (doc.state === 'ingesting') interval = 2000;
    else if (['uploaded', 'parsing', 'analyzing'].includes(doc.state)) interval = doc.stalled ? 10000 : 3000;
    if (!interval) return;
    if (document.hidden) return;
    S.pollKey = `${doc.id}:${doc.state}`;
    S.pollTimer = setInterval(async () => {
      if (document.hidden) {
        stopPolling();
        return;
      }
      if (S.modal || S.busy || S.polling) return;
      S.polling = true;
      try {
        if (doc.state === 'ingesting') {
          await api(`/api/documents/${encodeURIComponent(doc.id)}/ingest`);
        } else {
          await api(`/api/documents/${encodeURIComponent(doc.id)}/refresh`, { method: 'POST' });
        }
        await render({ skeleton: false });
      } catch (e) {
        stopPolling();
        toast(e.message || '轮询失败，已暂停自动刷新', 'error');
      } finally {
        S.polling = false;
      }
    }, interval);
  }

  function stopPolling() {
    if (S.pollTimer) clearInterval(S.pollTimer);
    S.pollTimer = null;
    S.pollKey = null;
  }

  // ---------------- 动作 ----------------

  function openModal(opts) {
    S.modal = opts;
    modalTitle.textContent = opts.title || '确认';
    modalBody.innerHTML = opts.body || '';
    modalConfirm.textContent = opts.confirmLabel || '确认';
    modalConfirm.className = `btn ${opts.danger ? 'btn-danger' : 'btn-primary'}`;
    modalMask.hidden = false;
    const focusable = opts.focus || modalConfirm;
    if (focusable && focusable.focus) focusable.focus();
  }

  function closeModal() {
    S.modal = null;
    modalMask.hidden = true;
    modalBody.innerHTML = '';
  }

  async function runDocAction(kind) {
    const doc = S.doc;
    if (!doc) return;
    const action = (doc.allowedActions || []).find((a) => a.action === kind);
    if (action && action.enabled === false) {
      toast(action.reason || '当前状态不允许该操作', 'error');
      return;
    }
    const noteEl = document.getElementById('reviewNote');
    const remarkEl = document.getElementById('reviewRemark');
    const note = noteEl ? noteEl.value.trim() : '';
    const remark = remarkEl ? remarkEl.value.trim() : '';

    if (kind === 'refresh') {
      try {
        await api(`/api/documents/${encodeURIComponent(doc.id)}/refresh`, { method: 'POST' });
        toast('已刷新远端状态');
        await render();
      } catch (e) {
        toast(e.message, 'error');
      }
      return;
    }
    if (kind === 'poll') {
      try {
        const info = await api(`/api/documents/${encodeURIComponent(doc.id)}/ingest`);
        toast(info.message || `入库进度 ${info.progress}%`);
        await render();
      } catch (e) {
        toast(e.message, 'error');
      }
      return;
    }
    if (kind === 'reanalyze') {
      openModal({
        title: '重新分析',
        body: '<p>将重新拉取分块并计算规则（最多 200 块）。若不达标会停留在“分析中”。</p>',
        confirmLabel: '开始重新分析',
        onConfirm: async () => {
          await api(`/api/documents/${encodeURIComponent(doc.id)}/analyze`, { method: 'POST' });
          toast('已重新分析');
        },
      });
      return;
    }
    if (kind === 'retry_parse') {
      openModal({
        title: '重新解析',
        body: `<p>${esc(C.hints.destructiveReparse)}</p><p class="cell-sub">当前审核结论（若有）将失效并保留在审计中。</p>`,
        confirmLabel: '重新解析并删除现有内容',
        danger: true,
        onConfirm: async () => {
          await api(`/api/documents/${encodeURIComponent(doc.id)}/retry`, { method: 'POST', body: { target: 'parse' } });
          toast('已重新提交解析');
        },
      });
      return;
    }
    if (kind === 'approve') {
      const a = doc.analysis || {};
      openModal({
        title: '确认通过',
        body: `<p>确认通过《${esc(doc.title)}》？</p>
          <p class="cell-sub">风险：${esc(a.risk ? C.risk[a.risk] : '—')}；阻断项：${esc(a.blockers || 0)} 个${a.blockerRules && a.blockerRules.length ? `（${esc(a.blockerRules.join('、'))}）` : ''}；覆盖率 ${esc(a.coverage ? pct(a.coverage.ratio) : '—')}。</p>
          <p class="cell-sub">通过后进入“已通过待入库”，不会自动入库。</p>
          <div class="field" style="margin-top:12px"><label for="modalRemark">备注（可选）</label><input id="modalRemark" type="text" maxlength="200" value="${esc(remark)}"></div>`,
        confirmLabel: '确认通过',
        onConfirm: async () => {
          const extra = document.getElementById('modalRemark');
          await api(`/api/documents/${encodeURIComponent(doc.id)}/review`, {
            method: 'POST',
            body: { decision: 'approve', note: (extra && extra.value.trim()) || remark },
          });
          toast('已通过，等待入库');
        },
      });
      return;
    }
    if (kind === 'return' || kind === 'reject') {
      const isReturn = kind === 'return';
      openModal({
        title: isReturn ? '退回文档' : '拒绝文档',
        body: `<p>${isReturn ? '文档将回到“已退回”，需重新分析后提交。' : '拒绝为终态，不可撤销。'}</p>
          <div class="field"><label for="modalNote">说明 <span class="req">*</span>（至少 10 字）</label>
          <textarea id="modalNote" rows="4" placeholder="请说明具体问题，便于上传者修改">${esc(note)}</textarea>
          <div class="cell-sub" id="modalNoteHint"></div></div>`,
        confirmLabel: isReturn ? '确认退回' : '确认拒绝',
        danger: !isReturn,
        onConfirm: async () => {
          const el = document.getElementById('modalNote');
          const value = el ? el.value.trim() : '';
          if (value.length < 10) {
            const hint = document.getElementById('modalNoteHint');
            if (hint) hint.textContent = `当前 ${value.length} 字，至少需要 10 字`;
            throw new Error('说明至少 10 个字');
          }
          await api(`/api/documents/${encodeURIComponent(doc.id)}/review`, {
            method: 'POST',
            body: { decision: kind, note: value },
          });
          toast(isReturn ? '已退回' : '已拒绝');
        },
      });
      return;
    }
    if (kind === 'resubmit') {
      openModal({
        title: '重新提交审核',
        body: '<p>将使用当前分析结果重新进入待审核队列。</p>',
        confirmLabel: '确认提交',
        onConfirm: async () => {
          await api(`/api/documents/${encodeURIComponent(doc.id)}/review`, {
            method: 'POST',
            body: { decision: 'resubmit', note: remark },
          });
          toast('已重新提交审核');
        },
      });
      return;
    }
    if (kind === 'ingest') {
      openModal({
        title: '确认入库',
        body: `<p>文档将从隔离库移入正式库 <strong>${esc(doc.targetKbId || '—')}</strong>，隔离库不再保留副本。</p>
          <p class="cell-sub">${esc(C.hints.ingestMove)}只有“移动任务完成且目标库解析完成”才计为已入库。</p>`,
        confirmLabel: '确认入库',
        onConfirm: async () => {
          await api(`/api/documents/${encodeURIComponent(doc.id)}/ingest`, { method: 'POST', body: {} });
          toast('已提交移动任务');
        },
      });
    }
  }

  async function submitModal() {
    if (!S.modal || !S.modal.onConfirm || S.busy) return;
    S.busy = true;
    modalConfirm.disabled = true;
    try {
      await S.modal.onConfirm();
      closeModal();
      await render();
    } catch (e) {
      toast((e.detail && e.detail.message) || e.message || '操作失败', 'error');
      if (e.detail && e.detail.code === 'E_NOTE_REQUIRED') {
        const hint = document.getElementById('modalNoteHint');
        if (hint) hint.textContent = '说明至少需要 10 个字';
      }
    } finally {
      S.busy = false;
      modalConfirm.disabled = false;
    }
  }

  async function uploadFiles(files) {
    const kbId = S.route.params.id;
    const scenarioEl = document.getElementById('upScenario');
    const scenario = scenarioEl ? scenarioEl.value : 'happy';
    for (const file of files) {
      const item = { name: file.name, size: file.size, status: '上传中', id: null, error: null };
      S.uploadQueue.unshift(item);
      renderUploadQueue();
      const fd = new FormData();
      fd.append('file', file, file.name);
      if (scenario && scenario !== 'happy') fd.append('scenario', scenario);
      try {
        const data = await api(`/api/knowledge-bases/${encodeURIComponent(kbId)}/documents/file`, {
          method: 'POST',
          body: fd,
          headers: scenario && scenario !== 'happy' ? { 'x-mock-scenario': scenario } : {},
        });
        item.status = '已提交';
        item.id = data.id;
      } catch (e) {
        const code = e.detail && e.detail.code;
        item.status = code === 'E_DUPLICATE_DOCUMENT' ? '已存在' : '失败';
        item.error = e.message;
      }
      renderUploadQueue();
    }
    const okCount = S.uploadQueue.filter((i) => i.status === '已提交').length;
    if (okCount) toast(`已提交 ${okCount} 个文件，正在进入解析流程`);
  }

  async function saveIdentity() {
    const name = document.getElementById('opName').value.trim();
    const role = document.getElementById('opRole').value;
    if (!name) {
      toast('请填写操作人姓名', 'error');
      return;
    }
    S.identity = { name, role };
    localStorage.setItem('weknora.identity', JSON.stringify(S.identity));
    try {
      await api('/api/config', { method: 'PUT', body: { operator: S.identity } });
      S.config = await api('/api/config');
      renderShellState();
      toast('身份已保存');
      await render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  // ---------------- 事件绑定 ----------------

  document.addEventListener('click', async (ev) => {
    const target = ev.target.closest('[data-action]');
    if (!target) {
      const modeBtn = ev.target.closest('[data-mode]');
      if (modeBtn) {
        document.querySelectorAll('#cfgMode button').forEach((b) => b.classList.toggle('active', b === modeBtn));
      }
      const statusBtn = ev.target.closest('[data-status]');
      if (statusBtn) {
        document.querySelectorAll('#mdStatus button').forEach((b) => b.classList.toggle('active', b === statusBtn));
        const help = document.getElementById('mdStatusHelp');
        if (help) help.textContent = statusBtn.dataset.status === 'draft' ? '草稿不参与检索，需发布后才进入解析。' : '发布后立即进入解析流程。';
      }
      return;
    }
    const action = target.dataset.action;
    if (action === 'reload') {
      await render();
      return;
    }
    if (action === 'refresh-list') {
      try {
        const kbId = S.route.name === 'kb' ? S.route.params.id : null;
        const res = await api('/api/documents/refresh', { method: 'POST', body: kbId ? { kbId } : {} });
        const failed = (res.failed || []).length;
        toast(failed ? `已刷新 ${res.count} 篇，${failed} 篇刷新失败` : `已刷新 ${res.count} 篇在途文档`, failed ? 'error' : undefined);
        await render();
      } catch (e) {
        toast(e.message || '刷新失败', 'error');
      }
      return;
    }
    if (action === 'save-identity') {
      await saveIdentity();
      return;
    }
    if (action === 'test-config') {
      target.disabled = true;
      try {
        const cfgForm = document.getElementById('configForm');
        const payload = { mode: (document.querySelector('#cfgMode .active') || {}).dataset ? document.querySelector('#cfgMode .active').dataset.mode : undefined };
        const endpoint = document.getElementById('cfgEndpoint');
        const credential = document.getElementById('cfgCredential');
        if (endpoint && endpoint.value.trim()) payload.endpoint = endpoint.value.trim();
        if (credential && credential.value.trim()) payload.credential = credential.value.trim();
        S.diag = await api('/api/config/test', { method: 'POST', body: payload });
        S.config = await api('/api/config');
        renderShellState();
        await render();
        toast(S.diag.connected ? '连接成功' : '连接失败，请查看诊断', S.diag.connected ? 'success' : 'error');
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        target.disabled = false;
      }
      return;
    }
    if (action === 'claim-review') {
      try {
        await api(`/api/documents/${encodeURIComponent(S.doc.id)}/claim-review`, { method: 'POST' });
        toast('已领取审核，其他操作人现在只能查看');
        await render();
      } catch (e) { toast(e.message, 'error'); }
      return;
    }
    if (action === 'release-review') {
      const force = target.dataset.force === '1';
      if (force && !window.confirm('强制释放他人的领取？该操作会写入审计。')) return;
      try {
        await api(`/api/documents/${encodeURIComponent(S.doc.id)}/release-review`, { method: 'POST', body: { force } });
        toast(force ? '已强制释放' : '已释放领取');
        await render();
      } catch (e) { toast(e.message, 'error'); }
      return;
    }
    if (action === 'doc-action') {
      await runDocAction(target.dataset.kind);
      return;
    }
    if (action === 'toggle-chunk') {
      const chunk = target.closest('.chunk');
      if (chunk) chunk.classList.toggle('open');
      return;
    }
    if (action === 'modal-cancel') {
      closeModal();
      return;
    }
    if (action === 'modal-confirm') {
      await submitModal();
      return;
    }
    if (action === 'focus-create') {
      const name = document.getElementById('kbName');
      if (name) name.focus();
      return;
    }
  });

  document.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.target;
    try {
      if (form.id === 'configForm') {
        const payload = { operator: S.identity };
        const endpoint = document.getElementById('cfgEndpoint').value.trim();
        const credential = document.getElementById('cfgCredential').value.trim();
        const authMode = document.getElementById('cfgAuthMode').value;
        const tenantId = document.getElementById('cfgTenant').value.trim();
        const modeBtn = document.querySelector('#cfgMode .active');
        if (endpoint) payload.endpoint = endpoint;
        if (credential) payload.credential = credential;
        payload.authMode = authMode;
        payload.tenantId = tenantId;
        if (modeBtn) payload.mode = modeBtn.dataset.mode;
        S.config = await api('/api/config', { method: 'PUT', body: payload });
        renderShellState();
        toast('配置已保存');
        await render();
        return;
      }
      if (form.id === 'kbForm') {
        const name = document.getElementById('kbName').value.trim();
        const description = document.getElementById('kbDesc').value.trim();
        const type = document.getElementById('kbType').value;
        const kb = await api('/api/knowledge-bases', { method: 'POST', body: { name, description, type } });
        toast('知识库已创建');
        location.hash = `#/kb/${encodeURIComponent(kb.id)}?tab=settings`;
        return;
      }
      if (form.id === 'targetForm') {
        const productionKbId = document.getElementById('prodKb').value;
        const moveMode = document.getElementById('moveMode').value;
        await api(`/api/knowledge-bases/${encodeURIComponent(S.route.params.id)}`, {
          method: 'PUT',
          body: { productionKbId: productionKbId || null, moveMode },
        });
        toast('已保存，后续入库将使用新目标');
        await render();
        return;
      }
      if (form.id === 'uploadFileForm') {
        const input = document.getElementById('upFiles');
        if (!input.files || input.files.length === 0) {
          toast('请先选择文件', 'error');
          return;
        }
        await uploadFiles(Array.from(input.files));
        return;
      }
      if (form.id === 'uploadUrlForm') {
        const url = document.getElementById('upUrl').value.trim();
        const title = document.getElementById('upUrlTitle').value.trim();
        const scenarioEl = document.getElementById('upScenario');
        const data = await api(`/api/knowledge-bases/${encodeURIComponent(S.route.params.id)}/documents/url`, {
          method: 'POST',
          body: { url, title, scenario: scenarioEl ? scenarioEl.value : undefined },
        });
        toast('已导入 URL，进入解析流程');
        location.hash = `#/docs/${encodeURIComponent(data.id)}`;
        return;
      }
      if (form.id === 'uploadMdForm') {
        const title = document.getElementById('upMdTitle').value.trim();
        const content = document.getElementById('upMdContent').value;
        const statusBtn = document.querySelector('#mdStatus .active');
        const scenarioEl = document.getElementById('upScenario');
        const data = await api(`/api/knowledge-bases/${encodeURIComponent(S.route.params.id)}/documents/markdown`, {
          method: 'POST',
          body: { title, content, status: statusBtn ? statusBtn.dataset.status : 'publish', scenario: scenarioEl ? scenarioEl.value : undefined },
        });
        toast(statusBtn && statusBtn.dataset.status === 'draft' ? '已保存为草稿（暂不参与检索）' : '已提交，进入解析流程');
        location.hash = `#/docs/${encodeURIComponent(data.id)}`;
        return;
      }
      if (form.id === 'auditFilterForm') {
        const docId = document.getElementById('auditDocId').value.trim();
        const action = document.getElementById('auditAction').value;
        const qs = new URLSearchParams();
        if (docId) qs.set('docId', docId);
        if (action) qs.set('action', action);
        location.hash = `#/audit?${qs.toString()}`;
        return;
      }
    } catch (e) {
      toast((e.detail && e.detail.message) || e.message || '操作失败', 'error');
    }
  });

  modalMask.addEventListener('click', (ev) => {
    if (ev.target === modalMask) closeModal();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (S.modal) closeModal();
      sidebar.classList.remove('open');
    }
    if (ev.key === 'Enter' && S.modal && ev.target === modalConfirm) {
      submitModal();
    }
  });

  document.getElementById('menuBtn').addEventListener('click', () => sidebar.classList.toggle('open'));

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPolling();
  });

  window.addEventListener('hashchange', () => {
    render();
  });

  // ---------------- 启动 ----------------

  async function boot() {
    try {
      const saved = JSON.parse(localStorage.getItem('weknora.identity') || 'null');
      if (saved && saved.name) S.identity = saved;
    } catch {
      /* ignore */
    }
    try {
      S.config = await api('/api/config');
      if (S.config.operator && S.config.operator.name && !S.identity.name) {
        S.identity = { name: S.config.operator.name, role: S.config.operator.role };
      }
    } catch (e) {
      S.config = null;
    }
    document.getElementById('opName').value = S.identity.name || '';
    document.getElementById('opRole').value = S.identity.role || 'admin';
    if (S.config && S.config.operator) {
      if (!S.identity.name) S.identity.name = S.config.operator.name;
      document.getElementById('opName').value = S.identity.name || '';
    }
    renderShellState();
    if (!location.hash) {
      location.hash = S.config && !S.config.configured ? '#/connect' : '#/kb';
      return;
    }
    render();
  }

  boot();
})();
