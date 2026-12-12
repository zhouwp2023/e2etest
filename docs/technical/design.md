# WeKnora 知识库构建管理后台 — 实施方案设计（design.md）

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.0（本节点新建） |
| 日期 | 2026-12-12 |
| 节点 | 方案设计（solution design） |
| 平台工作项 | issue-1797077413776327000（来源：本地；外部 ID：无） |
| 工作分支 | `feature/requirement-3-20261212-2142`（基线 `weknora-admin`） |
| 仓库 | `WeKnora-Admin`（github: zhouwp2023/e2etest），**根目录即应用根目录** |
| 输入 | `decisions.md`（D1–D6，最高优先）、`docs/product/requirement.md`（PRD）、`docs/product/design.md`（产品/技术参考）、`docs/ux/flows.md`、`docs/ux/design-spec.md`、`docs/ux/prototype/index.html`、上游 `requirement.md`（clarify 定稿，714 行）与本节点任务书 |
| 性质 | **实施方案设计 + 接口契约 + 风险与验证计划**。不含业务代码，不含已执行测试结论 |
| 本节点对仓库的改动 | **零**（`git status --porcelain` 为空）；唯一产物是本文件，位于运行工作区根目录 |

---

## 0. 速览、口径与边界

### 0.1 一页速览（实现决策册）

| 问题 | 本轮决策 | 依据 |
| --- | --- | --- |
| 运行形态 | 单进程 Node ≥ 20，HTTP + 静态资源同源，运行时零第三方依赖，`npm start` 一条命令 | 任务书；`requirement.md` §2.1 S1/S13、§11 |
| 数据存哪 | `WEKNORA_DATA_DIR`（默认 `.data/`）下 JSON/JSONL 文件；原子写 + `0600`；`config.json` 只存服务端 | `requirement.md` §10、FR-02 |
| 凭据如何不出浏览器 | 服务端代理全部上游调用；读接口只回掩码 `••••` + 末 4 位；日志/审计/错误体三处脱敏 | `requirement.md` FR-02、AC-R05/R42 |
| 模式默认 | `mock`（一条命令即可演示），常驻"演示数据"徽标 + 审计 `source=mock` | 任务书优先；`requirement.md` §14 C-01 |
| 状态机 | 11 个持久状态 + 表驱动迁移 + 守卫求值顺序，非法迁移 `409` 且写审计 | `requirement.md` §7（C-03） |
| 入库完成判据 | 任务 `completed` **∧** 目标库该文档 `parse_status=completed`；否则停留 `ingesting` 带 `target_parsing` | `decisions.md` D4；C-04 |
| 覆盖率 | 三常量 `fetchCapChunks=200` / `riskCapCoverage=80` / `approveCoverageMin=50`，全部可配 | `decisions.md` D2；C-09 |
| 适配器 | `real`（`fetch` + `FormData`，仅内置能力）与 `mock` 实现同一接口、同一信封、同一错误码；业务层无 `if (mock)` | `requirement.md` §9、AC-R47/R48 |
| 身份 | 请求头 `x-operator-name` + `x-operator-role`，服务端校验并写审计；明示非合规 | `decisions.md` D3；C-11 |
| 审计 | append-only JSONL，`intent`/`result` 两阶段，写失败则整笔拒绝（无痕不动作） | `requirement.md` §5、FR-11 |
| 测试 | `node --test`，真实 server 随机端口 + `fetch`；fake HTTP 覆盖 real adapter；不 sleep 靠 `mock/advance` | `requirement.md` §13.1 |
| 本轮不做 | SSO/多租户/RBAC、批量、分块编辑与启停、豁免、领取锁、取消解析、删除、概览页/独立诊断页、CSV 导出、真实联调 | `requirement.md` §2.2 N1–N10 |

### 0.2 口径优先级（冲突时自上而下）

1. 本节点任务书 + `docs/product/decisions.md`（D1–D6）；
2. 上游 `requirement.md`（clarify 定稿）——**本轮实现与测试的唯一验收基线**；
3. `docs/product/requirement.md`（PRD，不要求覆盖全部 60 条 AC）；
4. `docs/ux/flows.md`（已过 UX 评审）；
5. `docs/ux/design-spec.md` + `prototype/index.html`（视觉与交互基准，**基准而非逐像素复制**）；
6. `docs/product/design.md`（技术参考；其 `published` 判据、覆盖率"下限"、"默认 real"等旧口径已被 decisions.md D1/D2/D4 与任务书作废，**不得据其实现**）。

### 0.3 本节点做了什么 / 没做什么

**做了**：读完全部输入；把 11 态状态机、24 个内部端点、适配器契约、分析规则、审计协议、UI 视图与 390 适配、测试分层与 AC-R 映射固化为可实现的规格；识别并预先裁决 8 处上游文档之间的可实现性缺口（§15.2 SD-01~SD-08），供实现节点直接落地并在 `implementation.md` 记录。

**没做（不得读作已验证）**：
1. 未写任何业务代码，未创建 `package.json`，未运行任何测试 —— `test-report.md` 由实现/测试节点在仓库内实际运行后产出；
2. 未连接真实 WeKnora 实例（环境无实例，`decisions.md` D6），未联调、未压测、未做 AC 判定；
3. 未做浏览器实机渲染、对比度实测、390 实机验证；
4. 全文不含任何凭据。

### 0.4 仓库现状与"是否需要阻塞"

任务书要求"修改已有系统或修复缺陷时必须取得相关源码，缺少时明确阻塞"。核实结果：

```
$ git -C WeKnora-Admin status --porcelain      # 空
$ ls WeKnora-Admin
README.md  docs/
```

仓库**只有 9 份已批准文档，没有任何业务代码、构建脚本或既有 API**（`git log` 8 个提交全部为 `docs(...)`）。因此本任务是"在空仓库根目录新建应用"，不存在"既有源码缺失"的阻塞条件，也**不存在向后兼容负担**（详见 §13.1）。唯一需要"取得"的外部资产是 WeKnora 官方 Swagger，上游 clarify 与 PRD 已完成核对（PRD §0 来源 S1），本节点沿用其结论，不重复抓取。

---

## 1. 目标 → 实现映射

| 目标（`requirement.md` §1） | 落到本设计的哪一层 | 可判定信号（测试/走查） |
| --- | --- | --- |
| G1 全过程可见 | 文档详情聚合：`GET /api/documents/:id` 一次返回 L1/L2/分块数/风险/覆盖率/`allowedActions` | E2E 断言详情响应字段齐全；UI 顶部固定区 |
| G2 未经审核不进正式库 | 只有 `approved` + `admin` + 合法目标才能 `POST /ingest`；完成需双条件 | E2E 断言 `awaiting_review` 直接 ingest 被拒；`target_parsing` 不计入 `confirmed` |
| G3 入库前拦截问题 | 分析 blocker + 覆盖率下限进入通过守卫（服务端） | E2E 断言 `E_BLOCKERS_PRESENT` / `E_COVERAGE_TOO_LOW` |
| G4 全链路可审计 | 审计中间件包裹每个写动作（`intent`→`result`），append-only | E2E 断言审计条数与字段；断言无删除/修改路由 |
| G5 无实例可演示可测 | `mock` adapter + 场景码 + 手动推进；全流程 E2E 不依赖网络 | `npm test` 在无外网机器退出码 0 |

---

## 2. 运行形态与目录结构

### 2.1 运行时约束

- Node.js `>= 20`（`package.json` `engines.node`）；运行时依赖 **0**（`dependencies` 不存在或为 `{}`）。
- 仅使用内置模块：`node:http`、`node:fs`、`node:path`、`node:crypto`、`node:url`、`node:test`、`node:assert`；网络客户端用全局 `fetch`/`FormData`/`Blob`（Node 18+ 内置，非第三方）。
- 一条命令：`npm start` → `node src/server.js`。默认端口 `3000`，`PORT=0` 随机端口（测试用），启动后打印 `http://127.0.0.1:<port>  mode=<mock|real>`。
- 无构建步骤；静态资源直接由进程读取 `public/`。

**环境变量（env > `config.json` > 默认值）**

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口；`0` = 随机（测试） |
| `WEKNORA_DATA_DIR` | `<repo>/.data` | 数据目录（测试用 `fs.mkdtemp`） |
| `WEKNORA_MODE` | `mock` | `mock` / `real` |
| `WEKNORA_ENDPOINT` | 空 | 实例地址，如 `http://192.168.1.10:8080` |
| `WEKNORA_API_KEY` | 空 | 凭据（`authMode=apiKey`） |
| `WEKNORA_AUTH_MODE` | `apiKey` | `apiKey` / `bearer` |
| `WEKNORA_TENANT_ID` | 空 | 平台级 Key 的 `X-Tenant-ID`（可选） |
| `MOCK_STAGE_MS` | `500` | mock 每阶段推进间隔 |
| `MOCK_SCENARIO` | `happy` | 逗号分隔场景码（§8.4） |
| `STALL_AFTER_MS` | `600000` | 停滞判定阈值 |
| `FETCH_CAP_CHUNKS` | `200` | 单次分析最多拉取分块 |
| `RISK_CAP_COVERAGE` | `80` | 覆盖率低于此值风险封顶 `medium` |
| `APPROVE_COVERAGE_MIN` | `50` | 覆盖率低于此值禁止通过 |
| `MAX_UPLOAD_BYTES` | `20971520` | 上传体积上限（20 MB） |
| `UPSTREAM_TIMEOUT_MS` | `15000` | 普通上游请求超时 |
| `UPSTREAM_UPLOAD_TIMEOUT_MS` | `120000` | 上传请求超时 |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |
| `WEKNORA_TEST_AUDIT_FAIL` | 未设 | **测试专用**故障注入：审计写入必失败（验证"无痕不动作"），生产不使用 |

启动自检（失败即退出码 1，输出中文原因，不静默降级）：
1. 数据目录可创建且可写（`fs.accessSync(dir, W_OK)`）；
2. 已存在的 `config.json` 可解析且 `schemaVersion` 兼容；
3. `WEKNORA_MODE=real` 且 endpoint 语法非法 → 打印警告但允许启动（用户可在 `/connect` 修正），**不因未配置而拒绝启动**（FR-03 要求未配置时进入引导）。

### 2.2 目录结构

```
WeKnora-Admin/                      ← 应用根目录（仓库根）
├── package.json                    # start/test/engines，无运行时依赖
├── .gitignore                      # node_modules/ .data/ .agentflow/ *.log tmp/
├── README.md                       # 更新：安装、mock/real 配置、Key 权限、限制
├── implementation.md               # 实现节点产出：取舍与 C-01~C-11 落地
├── test-report.md                  # 测试节点产出：命令/退出码/结果/未验证范围
├── src/
│   ├── server.js                   # 进程入口：配置加载、adapter 装配、http server、优雅退出
│   ├── http/
│   │   ├── router.js               # 方法+路径匹配、JSON body 读取、上传路由分派
│   │   ├── respond.js              # ok/fail 信封、错误→HTTP 映射、脱敏
│   │   └── multipart.js            # 零依赖 multipart/form-data 解析（含大小上限）
│   ├── domain/
│   │   ├── errors.js               # AppError + 错误码表 + 中文文案 + hint
│   │   ├── state.js                # 11 态、迁移表、守卫、allowedActions
│   │   ├── analysis.js             # R1/R3/R5/R6/R9/R10 + 风险 + 覆盖率（纯函数）
│   │   ├── audit.js                # intent/result、查询折叠、脱敏
│   │   ├── documents.js            # 记录 CRUD、刷新推进、审核、重试、入库编排
│   │   └── kbs.js                  # 库列表/创建/入库目标校验
│   ├── storage/
│   │   ├── json-store.js           # 原子写（tmp+rename+fsync）、读、串行写队列
│   │   └── repos.js                # config/documents/kbs/analysis/audit 仓储
│   └── adapters/
│       ├── index.js                # createAdapter(mode, cfg) 工厂
│       ├── real.js                 # HTTP 客户端、信封解析、错误归一、能力探测
│       ├── mock.js                 # 种子、场景、阶段引擎、move 引擎
│       └── shape.js                # 远端字段 → 规范化对象（两 adapter 共用）
├── public/
│   ├── index.html                  # App Shell + 内联 SVG sprite（无外部资源）
│   ├── styles.css                  # design-spec token + 组件 + 390 响应式
│   ├── app.js                      # 哈希路由、视图渲染、轮询、动作
│   └── copy.js                     # 中文词表（文案集中）
└── test/
    ├── helpers/server.js           # 起真实 server（PORT=0）+ fetch 客户端 + 临时数据目录
    ├── helpers/fake-upstream.js    # fake WeKnora HTTP（记录请求、可编程响应）
    ├── config-store.test.js
    ├── state-machine.test.js
    ├── analysis.test.js
    ├── mock-adapter.test.js
    ├── real-adapter.test.js
    └── api-e2e.test.js
```

### 2.3 进程生命周期

- mock adapter 内部只有一个 `setInterval(tick, 100ms)`，且 `timer.unref()` —— 测试进程能自然退出。
- `SIGINT`/`SIGTERM`：`server.close()` → 等待进行中的写队列排空（上限 2s）→ 退出 0。
- 未捕获异常：记录脱敏日志后退出 1（不吞错，保证"启动失败可见"）。

---

## 3. 分层与模块职责

```
浏览器（同源 HTML/CSS/JS）
   │  仅 /api/*（JSON）与静态资源
┌──▼────────────────────────────────────────────────────────┐
│ http 层：router / respond / multipart                      │
│   — 解析请求、身份头提取、信封与错误映射、脱敏              │
├───────────────────────────────────────────────────────────┤
│ domain 层（业务唯一真相）                                   │
│   state（迁移+守卫） · analysis（规则） · documents（编排）  │
│   kbs（库与目标） · audit（两阶段留痕）                     │
├───────────────────────────────────────────────────────────┤
│ storage 层：json-store（原子写+串行） + repos               │
├───────────────────────────────────────────────────────────┤
│ adapters 层：统一语义接口                                   │
│   real（fetch + 信封 + 错误归一 + 能力探测）                │
│   mock（种子 + 场景 + 虚拟时钟 + move 任务）                │
└───────────────────────────────────────────────────────────┘
```

### 3.1 四条不可违反的不变量

| 编号 | 不变量 | 检查方式 |
| --- | --- | --- |
| INV-1 | 业务层不出现 `if (mode === 'mock')`；模式差异只在 `adapters/*` 内 | `grep -R "mock" src/domain src/http` 只允许出现在审计 `source` 与错误码文案 |
| INV-2 | 远端为真相：每次刷新以 adapter 返回覆盖本地 `remote`，不一致写 `state.reconcile` | E2E 断言 `state.reconcile` 记录存在 |
| INV-3 | 无痕不动作：写动作先 `intent` 审计，审计不可写则 `500 E_AUDIT_UNAVAILABLE` 且无副作用 | 故障注入用例断言状态未变 |
| INV-4 | 单进程串行写：所有落盘写经同一 promise 队列，禁止并发写同一文件 | `json-store` 单测（并发 20 次写后文件完整） |

### 3.2 关键函数签名（供实现与测试共用）

```js
// adapters/index.js
createAdapter({ mode, endpoint, authMode, credential, tenantId, mockScenario, mockStageMs })
  → { source, probe(), listKbs(), createKb(input), getKb(id),
      listDocuments(kbId, query), getDocument(id),
      uploadFile(kbId, { fileName, bytes, contentType }), importUrl(kbId, {url,title}),
      createMarkdown(kbId, {title,content,status}),
      listChunks(knowledgeId, {page,pageSize,chunkType}),
      getPreview(id), reparse(id),
      listMoveTargets(kbId), moveDocuments({sourceKbId,targetKbId,knowledgeIds,mode}),
      getMoveProgress(taskId),
      // mock 专用（real 抛 E_CAPABILITY_UNSUPPORTED）
      scenarios(), advance({docId, steps}), reset() }

// domain/state.js
canTransition(state, event, ctx) → { ok:true, to } | { ok:false, code, message }
transition(doc, event, ctx)      → { doc, audit:[{action,detail}] }
allowedActions(doc, ctx, role)   → [{ action, label, enabled, reasonCode?, reason? }]

// domain/analysis.js  （纯函数，无 IO）
analyze({ doc, chunks, total, fetched, limits }) → snapshot   // 同输入同输出

// domain/documents.js
refreshDocument(id, actor)     → doc
runAnalysis(id, actor, from)   → doc
review(id, {decision, note}, actor) → doc
retryParse(id, actor)          → doc
submitIngest(id, actor)        → doc
pollIngest(id)                 → doc
```

---

## 4. 数据模型与持久化

### 4.1 文件布局

| 文件 | 格式 | 内容 | 权限 |
| --- | --- | --- | --- |
| `config.json` | JSON | 连接、模式、身份、限额、`schemaVersion` | `0600` |
| `documents.json` | JSON 数组 | `DocumentRecord[]`（本地台账，含 `knowledgeId`） | `0600` |
| `kbs.json` | JSON | 本地库覆盖层：`{kbId, productionKbId, moveMode, updatedAt}` | `0600` |
| `analysis.json` | JSON map | `knowledgeId → AnalysisSnapshot` | `0600` |
| `audit.jsonl` | JSONL 追加 | `AuditEvent`，**只追加** | `0600` |
| `mock-state.json` | JSON | 仅 mock：远端内存态的落盘快照 | `0600` |

目录创建时 `0700`。所有写入：写 `<file>.tmp.<rand>` → `fsync` → `rename` → 目录 `fsync`。

### 4.2 `config.json`

```json
{
  "schemaVersion": 1,
  "endpoint": "http://192.168.1.10:8080",
  "authMode": "apiKey",
  "credential": "<服务端持有，读接口永不返回>",
  "tenantId": "",
  "mode": "mock",
  "operator": { "name": "张三", "role": "operator" },
  "limits": {
    "fetchCapChunks": 200, "riskCapCoverage": 80, "approveCoverageMin": 50,
    "stallAfterMs": 600000, "maxUploadBytes": 20971520
  },
  "capabilities": { "move": true, "spans": null, "chunksUpdate": null, "preview": null },
  "lastProbe": { "at": "2026-12-12T03:00:00.000Z", "connected": true, "kbCount": 2, "latencyMs": 12 }
}
```

读接口输出（**唯一允许的凭据形态**）：
```json
{ "endpoint": "...", "authMode": "apiKey", "credentialMasked": "••••a1b2",
  "credentialSource": "file", "mode": "mock", "operator": {...}, "limits": {...},
  "capabilities": {...}, "lastProbe": {...}, "configured": true }
```
`credentialSource` ∈ `file|env|none`；`configured = (mode==='mock') || (endpoint && credential)`。

### 4.3 `DocumentRecord`

```json
{
  "id": "doc_7f3a1c2b",
  "kbId": "kb_demo1",
  "targetKbId": null,
  "knowledgeId": "kn_01H...",
  "title": "员工手册.pdf",
  "sourceType": "file",
  "sourceRef": { "fileName": "员工手册.pdf", "size": 120345, "contentType": "application/pdf" },
  "uploader": { "name": "张三", "role": "operator" },
  "state": "awaiting_review",
  "createdAt": "2026-12-12T03:00:00.000Z",
  "updatedAt": "2026-12-12T03:02:11.000Z",
  "remote": {
    "parseStatus": "completed", "errorMessage": null,
    "lastActivityAt": "2026-12-12T03:01:40.000Z", "processedAt": "2026-12-12T03:01:40.000Z",
    "stallState": null, "fileSize": 120345, "fileType": "pdf", "chunkCount": 24
  },
  "analysis": { "status": "done", "risk": "medium", "coverage": {"fetched":200,"total":300,"ratio":0.667},
                "version": "analyzer-v1", "at": "...", "error": null },
  "review": { "conclusion": "return", "note": "第三章格式错乱，请重新导出后重传", "at": "...",
              "by": {"name":"李四","role":"reviewer"}, "selfReview": false },
  "reviewHistory": [ { "conclusion": "return", "note": "...", "at": "...", "by": {...}, "selfReview": false,
                       "supersededAt": "...", "supersededBy": "approve" } ],
  "ingest": { "taskId": null, "targetKbId": null, "mode": "reuse_vectors",
              "progress": 0, "processed": 0, "total": 1, "error": null,
              "startedAt": null, "completedAt": null, "targetParsed": null },
  "flags": { "parseStartedAudited": false, "parseCompletedAudited": false },
  "schemaVersion": 1
}
```

约束：`knowledgeId` 在 `uploaded` 之后必填，缺失即 `E_CONTRACT_INVALID`（写审计、不建记录）；`review` 为"当前生效结论"，被覆盖者进 `reviewHistory` 并带 `supersededAt/supersededBy`（PRD RR5 的最小落地，不引入 `in_review` 之外的新概念）。

### 4.4 `AnalysisSnapshot`

```json
{
  "knowledgeId": "...", "docId": "...", "analyzerVersion": "analyzer-v1",
  "analyzedAt": "2026-12-12T03:02:00.000Z", "status": "done",
  "risk": "high",
  "coverage": { "fetched": 200, "total": 300, "ratio": 0.6667 },
  "stats": { "chunkCount": 300, "totalChars": 51234, "avgLen": 170.8, "maxLen": 3120,
             "byType": {"text": 296, "summary": 2, "image_ocr": 2},
             "disabledCount": 0, "notReadyCount": 0, "dupRatio": 0.04 },
  "findings": [
    { "ruleId": "R6", "severity": "blocker", "title": "乱码/不可读",
      "evidence": { "chunkId": "ch_17", "sample": "����Æ· ½Ó¿Ú" },
      "chunkRef": { "id": "ch_17", "index": 17 }, "action": "重新解析或编辑该分块" }
  ]
}
```

### 4.5 `AuditEvent`（append-only）

```json
{ "id": "aud_01HG...", "requestId": "req_8c1d", "phase": "intent", "at": "2026-12-12T03:00:00.000Z",
  "actor": "李四", "role": "reviewer", "action": "review.approve",
  "targetType": "document", "targetId": "doc_7f3a1c2b", "note": "内容准确，可入库",
  "result": "pending", "source": "mock",
  "detail": { "selfReview": false, "from": "awaiting_review", "to": "approved" } }
```

- 一次写动作 = 最多 2 行（`phase=intent` / `phase=result`），共享 `requestId`；`result` 终值 ∈ `success|failed|denied`。
- 被拒绝的动作（403/409/422）也写：`phase='result'`，`result='denied'`，`detail.code`。
- `GET /api/audit` 默认 `view=latest`：按 `requestId` 折叠为一条（取 result 行；仅有 intent 行时取 intent）；`view=raw` 返回全部行（测试断言阶段用）。
- **不存在** 更新/删除路由；`serve` 层对 `/api/audit` 只注册 `GET`。

### 4.6 保留与清理

本轮**不做**自动清理（无定时任务），但 `schemaVersion` 与保留期常量（`documents 180d` / `audit 365d`）写入 `config.limits.retention`，为后续切片留位；`README` 明示"不做清理"。

### 4.7 迁移

`schemaVersion !== 1` 且无迁移函数 → 启动失败并提示"数据目录结构版本不兼容，请备份后清空 `.data/`"，避免半可用状态。

---

## 5. 内部 HTTP API（契约冻结）

### 5.1 通用约定

- 前缀 `/api`；请求/响应 `application/json; charset=utf-8`（上传为 `multipart/form-data`）。
- 成功：`200/201` `{"ok":true,"data":<...>}`；列表型 `data` 为 `{items:[], total, page, pageSize}`。
- 失败：`{"ok":false,"error":{"code":"E_XXX","message":"中文可读说明","hint":"下一步","detail":{}}}`。
- 身份头：`x-operator-name`（1–40 字符）、`x-operator-role`（`operator|reviewer|admin`）。缺失/非法 → `401 E_IDENTITY_REQUIRED`。
- 时间：一律 ISO8601 UTC（`Z`）；UI 转本地时区。
- 请求体上限 1 MB（上传除外）；超限 `413 E_PAYLOAD_TOO_LARGE`。
- 无 CORS 头（同源）；无 Cookie/Session。

### 5.2 错误码 → HTTP 映射（服务端唯一映射点）

| 内部码 | HTTP | 说明 | 可重试 |
| --- | --- | --- | --- |
| `E_IDENTITY_REQUIRED` | 401 | 缺身份头/角色非法 | 否 |
| `E_ROLE_FORBIDDEN` | 403 | 角色无权（同时写 `role.denied` 审计） | 否 |
| `E_VALIDATION` | 400 | 参数/长度/格式非法 | 否 |
| `E_NOTE_REQUIRED` | 400 | 退回/拒绝备注缺失或 <10 字 | 否 |
| `E_NOT_FOUND` | 404 | 本地文档/知识库不存在 | 否 |
| `E_DUPLICATE_DOCUMENT` | 409 | 上传 409 | 否 |
| `E_INVALID_TRANSITION` | 409 | 非法迁移（含入库重复提交） | 否 |
| `E_PAYLOAD_TOO_LARGE` | 413 | 上传/请求体超限 | 否 |
| `E_BLOCKERS_PRESENT` | 422 | 存在 blocker | 否（需修复或改判退回） |
| `E_COVERAGE_TOO_LOW` | 422 | 覆盖率 < `approveCoverageMin` | 是（重新分析） |
| `E_PARSE_NOT_COMPLETED` | 422 | 远端未解析完成 | 是（等待） |
| `E_NO_INGEST_TARGET` | 422 | 目标未配置/非法 | 否（需 Admin 配置） |
| `E_AUDIT_UNAVAILABLE` | 500 | 审计不可写 | 是 |
| `E_INTERNAL` | 500 | 未预期异常（已脱敏） | 是 |
| `E_NETWORK` | 502 | DNS/拒连/证书 | 是 |
| `E_CONTRACT_INVALID` | 502 | 上游结构不符（缺 `success`/`data.id`） | 否 |
| `E_UPSTREAM_5XX` | 502 | 上游 5xx | 是 |
| `E_NOT_CONFIGURED` | 503 | 未配置连接（mode=real 且缺 endpoint/credential） | 否 |
| `E_CAPABILITY_UNSUPPORTED` | 503 | 端点不存在/未实现（**不伪造成功**） | 否 |
| `E_AUTH_401` | 502 | 上游 401（凭据无效） | 否 |
| `E_FORBIDDEN_403` | 502 | 上游 403（权限不足） | 否 |
| `E_NOT_FOUND_404` | 404 | 上游 404（对象不存在/已删除） | 否 |
| `E_RATE_LIMIT_429` | 429 | 上游 429 | 是（退避） |
| `E_TIMEOUT` | 504 | 上游超时 | 是 |
| `E_MOCK_ONLY` | 400 | real 模式调用 mock 端点 | 否 |

> **为何上游 401/403 映射为 502**：本地 `401/403` 已被"身份/角色"占用（AC-R30/R35 断言 403 表示角色不足）。若不区分，测试与用户都会把"上游凭据无效"误读成"我没有权限操作本系统"。该取舍登记为 SD-01。

### 5.3 端点清单（24 个，与 `requirement.md` §8.2 对齐，不删减不改名）

| # | 方法 | 路径 | 角色 | 关键行为 |
| --- | --- | --- | --- | --- |
| 1 | GET | `/api/health` | 无 | `{status:'ok', mode, version, uptimeMs}` |
| 2 | GET | `/api/config` | 任意有效身份 | 掩码输出（§4.2） |
| 3 | PUT | `/api/config` | 见下 | 连接字段证 Admin；`operator` 子对象见 SD-02 |
| 4 | POST | `/api/config/test` | Admin | 诊断结构（§5.6）；失败也是 `200` + `data.connected=false` |
| 5 | GET | `/api/knowledge-bases` | 任意 | 未配置 → `503 E_NOT_CONFIGURED`；合并本地聚合 |
| 6 | POST | `/api/knowledge-bases` | Admin | `name` 1–80 必填；`description` ≤500；`type` 默认 `document`；重名/远端拒绝 → 可读错误 |
| 7 | PUT | `/api/knowledge-bases/:id` | Admin | 设 `productionKbId` / `description`；校验见 §6.5 |
| 8 | GET | `/api/knowledge-bases/:id/documents` | 任意 | `state`/`parseStatus`/`source`/`q`/`page`/`pageSize`；列表项含 `title/state/stateLabel/parseStatus/chunkCount/risk/sourceType/uploader/updatedAt` |
| 9 | POST | `/api/knowledge-bases/:id/documents/file` | 任意 | multipart 字段 `file`；上限；409 → `E_DUPLICATE_DOCUMENT` |
| 10 | POST | `/api/knowledge-bases/:id/documents/url` | 任意 | `{url,title?}`；`http(s)` 校验 |
| 11 | POST | `/api/knowledge-bases/:id/documents/markdown` | 任意 | `{title,content,status}`；`content` 1..200000；`status` 默认 `publish` |
| 12 | GET | `/api/documents/:id` | 任意 | L1+L2+分析摘要+`allowedActions` |
| 13 | POST | `/api/documents/:id/refresh` | 任意 | 拉远端 → 推状态机 → 必要时自动分析；幂等 |
| 14 | GET | `/api/documents/:id/chunks` | 任意 | `page`/`pageSize`(≤100)/`chunkType`；`completed` 前返回空 + 说明 |
| 15 | GET | `/api/documents/:id/analysis` | 任意 | 无快照 → `404 E_NOT_FOUND` + hint"尚未分析" |
| 16 | POST | `/api/documents/:id/analyze` | 任意 | 状态 ∈ {`analyzing`,`awaiting_review`,`returned`} |
| 17 | POST | `/api/documents/:id/review` | Reviewer/Admin | `{decision:'approve'\|'return'\|'reject'\|'resubmit', note}` |
| 18 | POST | `/api/documents/:id/retry` | 任意 | `{target:'parse'}`；状态须 `parse_failed` |
| 19 | POST | `/api/documents/:id/ingest` | Admin | 状态 ∈ {`approved`,`ingest_failed`}；含重试 |
| 20 | GET | `/api/documents/:id/ingest` | 任意 | 任务进度 + `targetParsed` + 目标库 |
| 21 | GET | `/api/audit` | 任意（范围见 §9.2） | `docId`/`actor`/`action`/`from`/`to`/`view`/`page` |
| 22 | GET | `/api/mock/scenarios` | 任意（仅 mock） | 场景码清单 + 当前生效集合 |
| 23 | POST | `/api/mock/advance` | 任意（仅 mock） | `{docId?, steps?}`；确定性推进 |
| 24 | POST | `/api/mock/reset` | Admin（仅 mock） | 重置演示数据（清 `mock-state.json` 并重新播种） |

可选增量（允许，不影响上表）：`GET /api/documents?state=&page=` 全局文档列表（供 390 卡片视图与"待办"计数复用）。

### 5.4 关键响应样例（供 E2E 断言）

`GET /api/documents/:id`
```json
{ "ok": true, "data": {
  "id": "doc_7f3a1c2b", "title": "员工手册.pdf", "kbId": "kb_demo1", "knowledgeId": "kn_01H...",
  "sourceType": "file", "sourceRef": {"fileName":"员工手册.pdf","size":120345},
  "uploader": {"name":"张三","role":"operator"}, "createdAt":"...","updatedAt":"...",
  "parseStatus": "completed", "errorMessage": null, "stallState": null,
  "stalled": false, "stalledForMs": null, "stalledLabel": null,
  "state": "awaiting_review", "stateLabel": "待审核",
  "chunkCount": 24, "analysis": {"risk":"low","coverage":{"fetched":24,"total":24,"ratio":1},"status":"done"},
  "reviewHistory": [], "ingest": null,
  "allowedActions": [
    {"action":"approve","label":"通过","enabled":true},
    {"action":"return","label":"退回","enabled":true},
    {"action":"reject","label":"拒绝","enabled":true},
    {"action":"reanalyze","label":"重新分析","enabled":true}
  ],
  "source": "mock"
}}
```

`GET /api/documents/:id/ingest`（D4 未满足时）
```json
{ "ok": true, "data": { "state": "ingesting", "taskId": "mv_1", "status": "completed",
  "progress": 100, "processed": 1, "total": 1, "failed": 0, "error": null,
  "targetKbId": "kb_demo_prod", "targetParsed": false, "confirmed": false,
  "message": "已移入正式库，目标库解析中（暂不计入已入库）" } }
```

### 5.5 multipart 解析规格（零依赖）

- 仅接受 `multipart/form-data` 且含 `boundary`；否则 `400 E_VALIDATION`。
- 解析策略：先按 `Content-Length` 预检 `maxUploadBytes + 64KB`（超限立即 `413`，不读流），再流式累积并按"实际字节数"二次校验。
- 支持字段：`file`（必填，含 `filename`）、`fileName`、`metadata`（忽略内容）、`scenario`（mock 场景提示，见 SD-05）。
- 文件名：优先 `filename*`（RFC5987），否则 `filename`；`path.basename` 去除目录成分防穿越；非 UTF-8 时按 latin1→UTF-8 回退解码。
- 二进制安全：只按 boundary 切片，不按行解析；`\r\n` 结尾规范化。
- 结果：`{ fields: {name: value}, files: [{ field, fileName, contentType, bytes }] }`。

### 5.6 测试连接诊断结构（`POST /api/config/test`）

```json
{ "ok": true, "data": {
  "connected": false, "latencyMs": 12, "kbCount": null, "mode": "real",
  "checks": [
    {"id":"syntax","label":"地址语法","status":"pass","advice":"已规范化：http://host:8080（自动追加 /api/v1）"},
    {"id":"network","label":"DNS/建连","status":"fail","advice":"检查地址与网络；内网实例需本机可达","code":"E_NETWORK"},
    {"id":"tls","label":"TLS 证书","status":"skip"},
    {"id":"http","label":"HTTP 可达","status":"skip"},
    {"id":"auth","label":"API Key 鉴权","status":"skip"},
    {"id":"scope","label":"权限范围","status":"skip"},
    {"id":"capability","label":"能力探测","status":"skip"}
  ]
} }
```
7 步顺序固定：`syntax → network → tls → http → auth → scope → capability`。**地址语法失败立即返回，不发起任何上游请求**（AC-R04 依赖此行为）。mock 模式按场景码产出对应失败项（401/403/429/网络），并给出 `source:'mock'`。

---

## 6. 状态机实现

### 6.1 11 个持久状态（`requirement.md` §7.1 / C-03）

| 状态 | 中文 | 进入条件 | 终态 |
| --- | --- | --- | --- |
| `uploaded` | 已提交待解析 | 拿到 `knowledgeId` | 否 |
| `parsing` | 解析中 | `parse_status ∈ {pending,processing,finalizing}` | 否 |
| `parse_failed` | 解析失败 | `failed` 或 `cancelled`（原因="远端已取消"） | 否 |
| `analyzing` | 分析中 | 远端 `completed`，开始拉分块 | 否 |
| `awaiting_review` | 待审核 | 分析完成且覆盖率 ≥ `approveCoverageMin` | 否 |
| `returned` | 已退回 | Reviewer 退回（备注 ≥10 字） | 否 |
| `approved` | 已通过待入库 | 通过守卫满足 | 否 |
| `rejected` | 已拒绝 | 拒绝（备注 ≥10 字） | **是** |
| `ingesting` | 入库中 | `move` 任务已提交 | 否 |
| `ingest_failed` | 入库失败 | 任务 `failed` | 否 |
| `confirmed` | 已入库 | 任务 `completed` ∧ 目标文档 `parse_status=completed` | **是** |

派生标记（不落库，仅影响文案与守卫）：`stalled`、`coverage_low`、`self_review`、`target_parsing`。

### 6.2 迁移表（表驱动，`state.js` 单一数据源）

| from | event | 守卫 | to | 副作用（审计动作） |
| --- | --- | --- | --- | --- |
| `uploaded` | `refresh` | 远端非终态 | `parsing` | `parse.started`（每文档首次一次） |
| `uploaded` | `refresh` | 远端 `completed` | `analyzing` | `parse.completed` → 自动分析 |
| `uploaded` | `refresh` | 远端 `failed`/`cancelled` | `parse_failed` | `parse.failed` |
| `parsing` | `refresh` | 远端 `completed` | `analyzing` | `parse.completed` → 自动分析 |
| `parsing` | `refresh` | 远端 `failed`/`cancelled` | `parse_failed` | `parse.failed` |
| `parsing` | `refresh` | 静默 > 阈值 | `parsing`（`stalled`） | 无（派生，不写审计） |
| `parse_failed` | `retry:parse` | adapter 可重解析 | `parsing` | `retry.parse` |
| `analyzing` | `analysis:done` | `ratio ≥ approveCoverageMin/100` | `awaiting_review` | `analysis.done`（来自 `returned` 时追加 `review.resubmit`，见 SD-07） |
| `analyzing` | `analysis:fail` | 拉取失败或 `ratio < min` | `analyzing`（不变） | `analysis.failed` |
| `analyzing` | `reanalyze` | 身份有效 | `analyzing` | `review.reanalyze` |
| `analyzing` | `return` | 分析已产出（`analysis.status` 非空）∧ 备注 ≥10 字 ∧ 角色 ∈ {reviewer,admin} | `returned` | `review.return`（`detail.from='analyzing'`） |
| `analyzing` | `reject` | 分析已产出 ∧ 备注 ≥10 字 ∧ 角色 ∈ {reviewer,admin} | `rejected` | `review.reject`（`detail.from='analyzing'`） |
| `awaiting_review` | `reanalyze` | 角色 ∈ {reviewer,admin} | `analyzing` | `review.reanalyze` |
| `awaiting_review` | `approve` | 见 §6.3 守卫 G-A | `approved` | `review.approve`（含 `self_review`） |
| `awaiting_review` | `return` | 备注 ≥10 字 ∧ 角色 | `returned` | `review.return` |
| `awaiting_review` | `reject` | 备注 ≥10 字 ∧ 角色 | `rejected` | `review.reject` |
| `returned` | `reanalyze` | 身份有效 | `analyzing` | `review.reanalyze` |
| `returned` | `resubmit` | 有效快照 ∧ `ratio ≥ min` | `awaiting_review` | `review.resubmit` |
| `returned` | `reject` | 备注 ≥10 字 ∧ 角色 | `rejected` | `review.reject` |
| `approved` | `ingest` | G-I（§6.3） | `ingesting` | `ingest.submit` |
| `ingesting` | `poll` | 任务 `completed` ∧ 目标文档 `completed` | `confirmed` | `ingest.done`（记 `targetKbId`） |
| `ingesting` | `poll` | 任务 `completed` ∧ 目标文档未完成 | `ingesting`（`target_parsing`） | 无（文案"目标库解析中，暂不计入已入库"） |
| `ingesting` | `poll` | 任务 `failed` | `ingest_failed` | `ingest.failed`（保留结论） |
| `ingest_failed` | `ingest` | G-I 且角色 Admin | `ingesting` | `retry.ingest` |
| 任意非终态 | — | 删除/取消解析 | **不提供**（本轮不做，见 N5） | — |

**非法迁移清单（必须 `409` + `transition.denied` 审计）**：`awaiting_review→confirmed`、`uploaded→approved`、`approved→confirmed`、`rejected→*`、`confirmed→*`、`parse_failed→awaiting_review`、`ingesting→ingest`（重复提交）、`uploaded→awaiting_review`（跳过分析）。

### 6.3 守卫（服务端唯一实现，UI 只渲染）

**求值顺序（决定返回哪个错误码，必须按此顺序实现）**

| 步骤 | 检查 | 失败码 |
| --- | --- | --- |
| 1 | 身份头存在且角色合法 | `401 E_IDENTITY_REQUIRED` |
| 2 | 角色满足该动作最低要求 | `403 E_ROLE_FORBIDDEN` |
| 3 | 状态可达（见迁移表） | `409 E_INVALID_TRANSITION` |
| 4 | 领域守卫（下表） | 422 系列 |

**例外（SD-03）**：`approve` 在 `state='analyzing'` 且 `analysis.status='partial'` 且 `ratio < min` 时，返回 `422 E_COVERAGE_TOO_LOW` 而不是 `409` —— 否则 AC-R26（"覆盖率 < `approveCoverageMin` 时尝试通过 → 422"）无法构造，因为低覆盖文档按迁移表根本到不了 `awaiting_review`。状态仍然不变。

> 缺陷修复轮（2026-12-12）补注：迁移表因此由 **22 条边增至 24 条**（新增 `analyzing --return--> returned`、`analyzing --reject--> rejected`，11 态不变）。原因是低覆盖文档只会停在 `analyzing`，若没有这两个出口，"退回/拒绝"这条 D2 要求的人工结论路径对该文档永不收敛（B-1）。`approve` 仍无 `analyzing` 出口，G-A 守卫不动。


| 守卫 | 定义 |
| --- | --- |
| G-A `approve` | `remote.parseStatus==='completed'` ∧ `blockers===0` ∧ `analysis.coverage.ratio*100 ≥ approveCoverageMin` |
| G-R `return/reject` | `note.trim().length ≥ 10` |
| G-I `ingest` | `role==='admin'` ∧ 目标合法（§6.5） ∧ `remote.parseStatus==='completed'` ∧ `state !== 'ingesting'` |
| G-D4 `poll` | `task.status==='completed'` ∧ 目标库该文档 `parse_status==='completed'` |

守卫失败的具体码：未解析完成 → `E_PARSE_NOT_COMPLETED`；有 blocker → `E_BLOCKERS_PRESENT`（`detail.rules=['R1','R6']`）；覆盖不足 → `E_COVERAGE_TOO_LOW`（`detail: {ratio, min}`）。

### 6.4 `allowedActions` 生成

由 `(state, role, doc)` 计算，返回**所有**候选动作（含禁用原因），UI 据此渲染按钮与行内说明：

```js
// 例：awaiting_review + reviewer + 有 R6 blocker
[{action:'approve', label:'通过', enabled:false, reasonCode:'E_BLOCKERS_PRESENT',
  reason:'存在 1 个阻断项（R6），服务端将拒绝通过'},
 {action:'return',  label:'退回', enabled:true},
 {action:'reject',  label:'拒绝', enabled:true},
 {action:'reanalyze', label:'重新分析', enabled:true}]
```
无权限的动作**不出现**在 `allowedActions` 中（与 design-spec §6.6 "权限不足不渲染"一致）；状态不满足的动作出现但 `enabled:false`。

### 6.4.1 派生标记计算（纯函数，详情响应同时给出）

```js
const active = ['pending','processing','finalizing'];
stalledForMs = active.includes(remote.parseStatus) && remote.lastActivityAt
  ? Math.max(0, now - Date.parse(remote.lastActivityAt)) : null;
stalled   = stalledForMs !== null && stalledForMs > limits.stallAfterMs;   // 不自动取消
backlog   = remote.stallState === 'queued';
stalledLabel = stalled ? `疑似停滞 · 已静默 ${Math.floor(stalledForMs/60000)} 分钟` : null;
coverageLow = analysis.coverage.ratio * 100 < limits.riskCapCoverage;
targetParsing = state === 'ingesting' && doc.ingest?.targetParsed === false;
selfReview = doc.review?.by?.name === doc.uploader.name;
```
`stalled`/`backlog` 只影响文案与提示，**不写审计、不改状态**（`requirement.md` §7.1 派生标记）。

### 6.5 入库目标合法性（`reason` 供 UI 直接展示）

```js
function checkTarget({ sourceKbId, targetKbId, kbs, moveTargets, adapterSource }) → 
  { ok:true } | { ok:false, code:'E_NO_INGEST_TARGET', reason:'...' }
```
判定顺序：未配置 → "未配置正式库"；等于源库 → "目标库不能是源库自身"；目标不存在 → "目标库不存在"；type 不同 → "与源库类型不一致"；real 且不在 `move-targets` → "embedding 模型不一致或为临时库"；否则合法。
`PUT /api/knowledge-bases/:id` 用同一函数校验（DB 不写非法值），非法 → `400 E_VALIDATION` + 具体原因（AC-R09 要求 400）。

### 6.6 刷新推进伪代码（`documents.refreshDocument`）

```js
async function refreshDocument(id, actor) {
  const doc = repo.get(id);                                    // 404 if missing
  const remote = await adapter.getDocument(doc.knowledgeId);    // 若抛错 → 写审计 failed，状态不变
  assertContract(remote.id);                                    // 缺 id → E_CONTRACT_INVALID + 审计
  const changed = reconcile(doc, remote);                       // 覆盖 remote 快照，返回是否与本地推断冲突
  if (changed) audit('state.reconcile', {...});

  switch (doc.state) {
    case 'uploaded':
    case 'parsing':
      const status = remote.parseStatus;
      if (TERMINAL_FAIL.has(status)) { toParseFailed(doc, remote); break; }
      if (status === 'completed') { toAnalyzing(doc); await runAnalysis(doc, actor); break; }
      toParsing(doc);                                            // 首次写 parse.started
      markStalled(doc, remote);                                  // 派生标记，不写审计
      break;
    case 'analyzing':
      if (doc.analysis.status !== 'done') await runAnalysis(doc, actor);
      break;
    case 'ingesting':
      return pollIngest(doc);                                    // 推进 D4
  }
  repo.save(doc);
  return doc;
}
```
幂等：`refresh` 可在任意状态重复调用；`parse.started`/`parse.completed` 以 `doc.flags.parseStartedAudited` / `doc.flags.parseCompletedAudited` 去重（每文档只记一次）。

---

## 7. 分析引擎（服务端、确定性）

### 7.1 输入/输出

输入：`{ doc.remote, chunks:[{id,index,type,content,isEnabled,indexStatus}], total, fetched, limits }`
输出：`AnalysisSnapshot`（§4.4）。纯函数：无 IO、无 `Date.now()`（`analyzedAt` 由调用方注入）、无随机。

### 7.2 规则（本轮 6 条，与 `requirement.md` FR-08 完全一致）

| 规则 | 判定式 | 严重度 | 证据 | 阈值常量 |
| --- | --- | --- | --- | --- |
| R1 解析结果为空 | `parseStatus==='completed' && total===0` | blocker | `{chunkCount:0}` | — |
| R6 乱码/不可读 | 控制字符（除 `\n\t\r`）占比 > 1% ∨ 含 `U+FFFD` ∨ 非目标语种字符占比 > 40% | blocker | `{chunkId, sample≤80}`，最多列 3 条 | `ctrlRatio=0.01`、`foreignRatio=0.4` |
| R3 超长分块 | 任一块 `content.length > 2000` | warning | `{chunkId, len}`（取最长 1 条） | `maxChunkChars=2000` |
| R5 重复分块 | 归一化去重后 `duplicated/total > 0.20` | warning | 2 个重复块 `id` | `dupRatio=0.2` |
| R9 摘要缺失 | 无 `type==='summary'` 分块 | info | — | — |
| R10 多媒体块异常 | `type==='image_ocr'` 且 `content.trim()===''` | info | `chunkIds[]`（最多 5 个） | — |

**归一化（写死，供复核）**：`trim` → 连续空白折叠为单空格 → 全角转半角（`U+FF01–U+FF5E` → `-0xFEE0`）→ `toLowerCase()`。

**"非目标语种"定义（SD-04，PRD 未给集合）**：目标字符 = CJK 统一表意文字（`U+4E00–U+9FFF`）、ASCII 可见字符（`0x20–0x7E`）、中文全角标点（`U+3000–U+303F`、`U+FF00–U+FFEF`）、空白。其余计为"非目标字符"。`foreignRatio = 非目标字符数 / 非空白字符总数`。

**规则求值顺序**：R1 → R6 → R3 → R5 → R9 → R10（finding 列表按此顺序，保证输出稳定可比对）。

### 7.3 风险合成与覆盖率

```js
risk = findings.some(f => f.severity==='blocker') ? 'high'
     : findings.filter(f => f.severity==='warning').length >= 2 ? 'medium'
     : 'low';
if (coverage.ratio * 100 < limits.riskCapCoverage) risk = risk === 'high' ? 'high' : 'medium';
```
- `coverage.ratio = fetched / total`（`total>0`），`total===0` → `ratio:0` 且触发 R1；
- `fetched = min(total, fetchCapChunks)`；当 `total > cap` 时 `ratio < 1`，UI 必须显示"已分析 X / Y 块（Z%）"，**且风险最高 `medium`**（AC-R25）；
- `ratio*100 < approveCoverageMin` → 停留 `analyzing`，`analysis.status='partial'`，通过请求返回 `E_COVERAGE_TOO_LOW`（AC-R26）。

### 7.4 分块拉取

```js
async function fetchChunks(adapter, knowledgeId, cap) {
  const pageSize = 100;                       // 远端上限 100
  const first = await adapter.listChunks(knowledgeId, {page:1, pageSize});
  const total = first.total;
  const items = [...first.items];
  for (let page = 2; items.length < Math.min(total, cap); page++) {
    const next = await adapter.listChunks(knowledgeId, {page, pageSize});
    if (!next.items.length) break;
    items.push(...next.items);
  }
  return { chunks: items.slice(0, cap), total, fetched: Math.min(total, cap, items.length) };
}
```
任何一页失败 → 抛错，`runAnalysis` 记为 `analysis.status='failed'` + 审计 `analysis.failed`，**状态停留 `analyzing`**（AC-R28）。

### 7.5 确定性保障

- 所有集合遍历用稳定排序（按 `chunk.index`，其次 `id`）；
- 浮点比值统一 `Number(x.toFixed(4))` 后再比较与输出；
- finding 内证据排序固定（R6 按 `index` 升序取前 3）；
- 快照含 `analyzerVersion`，规则变更必须升版本（否则视为实现缺陷）。

---

## 8. 适配器层

### 8.1 统一语义接口

见 §3.2。所有方法返回**规范化对象**（`shape.js`），字段名与枚举不随实现变化：

```js
KB        = { id, name, description, type:'document'|'faq'|'wiki', embeddingModelId, documentCount, updatedAt }
Document  = { id, kbId, title, fileName, fileType, fileSize, parseStatus, errorMessage,
              stallState:null|'queued'|'stalled', lastActivityAt, processedAt,
              pendingSubtasksCount, chunkCount, createdAt }
Chunk     = { id, knowledgeId, index, type, content, length, isEnabled, indexStatus }
MoveTask  = { id, status:'pending'|'processing'|'completed'|'failed', progress, total, processed, failed, error, createdAt, updatedAt }
Probe     = { connected, latencyMs, kbCount, checks:[] }
Capability= { move:boolean|null, moveTargets:boolean|null, spans:boolean|null,
              chunksUpdate:boolean|null, preview:boolean|null, reparse:boolean|null }
```
每个返回值附带 `source: 'real'|'mock'`（由 `createAdapter` 注入，不散落在实现里）。

### 8.2 real adapter

| 项 | 规定 |
| --- | --- |
| 基址 | `{endpoint}` 去尾 `/` 与尾 `/api/v1` → 追加 `/api/v1` |
| 认证 | `apiKey` → `X-API-Key`；`bearer` → `Authorization: Bearer`；有 `tenantId` → `X-Tenant-ID` |
| 超时 | 普通 15s、上传 120s（均可配），用 `AbortController` + `AbortSignal.timeout` 双保险 |
| 重试 | **仅 GET** 自动重试 2 次（100ms/300ms 退避）；`POST` 一律不重试（防重复创建） |
| 成功信封 | `{success:true, data}`；列表 `{success:true, data:[...], total, page, page_size}`；兼容 `data.items` 形态 |
| 错误信封 | `{code:<int>, message, details}`（**与成功体不同构，必须分别解析**） |
| 分页 | 文档 `page_size ≤ 1000`、分块 `≤ 100`（由调用方约束） |
| 契约校验 | 缺 `success` 字段 → `E_CONTRACT_INVALID`；缺 `data.id`（文档） → `E_CONTRACT_INVALID` |
| 能力探测 | 首次调用某能力时按需探测，命中 404/405 → 记 `capabilities[x]=false` 并抛 `E_CAPABILITY_UNSUPPORTED`；**绝不返回空数组冒充成功** |
| 脱敏 | 请求日志只记 `method path status ms code`；`X-API-Key`/`Authorization` 恒为 `***` |

**端点映射（本轮必须实现的 11 个 + 4 个可选）**

| 语义 | 方法与路径 | 备注 |
| --- | --- | --- |
| `probe` | `GET /knowledge-bases` | 200 即连接有效；**不用 `/tenants/current`**（仅 Bearer） |
| `listKbs` | `GET /knowledge-bases` | — |
| `createKb` | `POST /knowledge-bases` | `name` 必填；201 |
| `getKb` | `GET /knowledge-bases/:id` | 可选（详情/类型校验） |
| `listDocuments` | `GET /knowledge-bases/:id/knowledge` | `page/page_size/parse_status/keyword` |
| `uploadFile` | `POST /knowledge-bases/:id/knowledge/file` | `FormData` + `Blob`，字段 `file`（+`fileName`）；409 → `E_DUPLICATE_DOCUMENT` |
| `importUrl` | `POST /knowledge-bases/:id/knowledge/url` | 201；409 同上 |
| `createMarkdown` | `POST /knowledge-bases/:id/knowledge/manual` | **`status` 必传**（默认 `publish`，否则远端默认 `draft` 不入检索） |
| `getDocument` | `GET /knowledge/:id` | 轮询主端点；含 `stall_state` |
| `listChunks` | `GET /chunks/:knowledgeId` | `page/page_size/chunk_type` |
| `listMoveTargets` | `GET /knowledge-bases/:id/move-targets` | 空数组 = 无合法目标 |
| `moveDocuments` | `POST /knowledge/move` | `mode` 必填、`knowledge_ids` 1..20 |
| `getMoveProgress` | `GET /knowledge/move/progress/:taskId` | `status/progress/total/processed/failed/error` |
| `reparse`（可选） | `POST /knowledge/:id/reparse` | 缺失 → `E_CAPABILITY_UNSUPPORTED`，`retry` 按钮降级 |
| `getPreview`（可选） | `GET /knowledge/:id/preview` | 缺失 → 同上，**不伪造预览** |
| `spans`（可选） | `GET /knowledge/:id/spans` | 本轮不做阶段树 UI，仅用于能力探测 |

**错误归一（输入 = HTTP 状态 + 业务码 + 结构可解析性）**

| 上游 | 内部码 |
| --- | --- |
| 401 / `1001` | `E_AUTH_401` |
| 403 / `1002` | `E_FORBIDDEN_403` |
| 404 / `1003` | `E_NOT_FOUND_404`（若为能力端点 → `E_CAPABILITY_UNSUPPORTED`） |
| 405 | `E_CAPABILITY_UNSUPPORTED` |
| 409 / `1005`（上传） | `E_DUPLICATE_DOCUMENT` |
| 409 / `1005`（其他） | `E_INVALID_TRANSITION` |
| 400 / `1000` / `1010` | `E_VALIDATION` |
| 429 / `1006` | `E_RATE_LIMIT_429` |
| ≥500 / `1007` `1008` | `E_UPSTREAM_5XX` |
| `2201`/`2200` | `E_UPSTREAM_5XX` + `hint:"实例向量库不可用，请先修复 WeKnora 侧"` |
| `2400` | `E_VALIDATION` + `hint:"URL 导入缺少必要前置配置"` |
| 超时 / `1009` | `E_TIMEOUT` |
| `ECONNREFUSED/ENOTFOUND/ERR_TLS_*` | `E_NETWORK` |

### 8.3 mock adapter

**内存态 + 落盘快照**（SD-06）：避免"重启后本地记录指向不存在的远端 id"这类幽灵记录。`mock-state.json` 每次变更后原子写；`/api/mock/reset` 删除并按种子重建。

**种子（固定 ID + 固定内容，保证可复现）**

| 库 | 说明 |
| --- | --- |
| `kb_demo1` | `type=document`，`productionKbId=kb_demo_prod`（可入库） |
| `kb_demo2` | `type=document`，**未配置目标**（AC-R36 用） |
| `kb_demo_prod` | 正式库（`document`，同 embedding），`move-targets` 指向它 |
| `kb_demo_faq` | `type=faq`（不可上传，用于类型拦截文案） |

| 文档 | 覆盖 |
| --- | --- |
| `doc_ok` | `completed` + 24 块（含 `summary`/`image_ocr`）→ 正常审核通过路径 |
| `doc_parse_failed` | `failed` + `error_message`（AC-R18/R19） |
| `doc_stalled` | `processing` + `stall_state='stalled'` + 冻结 `last_activity_at`（AC-R20） |
| `doc_backlog` | `pending` + `stall_state='queued'`（积压文案分支） |
| `doc_empty` | `completed` + 0 块 → R1 blocker（AC-R23） |
| `doc_garbled` | 含 `U+FFFD` 与高控制字符块 → R6 blocker（AC-R24） |
| `doc_over_cap` | 300 块 → `200/300=66.7%`，风险封顶 `medium`（AC-R25） |
| `doc_huge` | 1000 块 → `200/1000=20%` < 50% → `E_COVERAGE_TOO_LOW`（AC-R26） |
| `doc_long_chunk` | 含 >2000 字块 → R3 warning |

**场景码（`MOCK_SCENARIO` 或上传时 `scenario` 字段/`x-mock-scenario` 头）**

| 场景 | 表现 | 覆盖 AC |
| --- | --- | --- |
| `happy` | 全流程正常 | R11/R17/R29/R37 |
| `parse_failed` | 阶段推进到 `processing` 后 `failed` + `error_message` | R18/R19 |
| `stalled` | 停在 `processing`，`stall_state='stalled'`，`lastActivityAt` 冻结 | R20 |
| `empty_doc` | `completed` 且 0 块 | R23 |
| `garbled` | 含乱码块 | R24 |
| `over_cap_chunks` | 300 块 | R25 |
| `huge_chunks` | 1000 块 | R26 |
| `duplicate` | 同名/同 URL 返回 409 | R14 |
| `no_target` | `move-targets` 为空 | R36 |
| `auth_401` / `forbidden_403` | `probe` 失败 | R44（接口码全覆盖） |
| `rate_429` | 前 3 次 429 后成功 | R44 |
| `move_failed` | 任务 `failed` | R38 |
| `move_target_parsing` | **任务 `completed` 但目标文档 `processing`**（D4 分支） | R39 |
| `move_partial` | `failed>0` | 仅 adapter 单测覆盖（单条入库无法从 UI 触发，如实登记） |
| `chunk_list_failed` | `listChunks` 抛 5xx | R28 |

**阶段引擎**：`stageIndex: 0(pending) → 1(processing) → 2(finalizing) → 3(completed|failed)`；`nextStageAt = now + MOCK_STAGE_MS`。单一 `setInterval(tick, 100ms).unref()`；`tick()` 只推进 `now >= nextStageAt` 的文档与任务。
**手动推进**：`POST /api/mock/advance {docId?, steps?}` 无视时间强制推进 `steps`（默认 1；`steps: 99` = 直达终态），**测试不得依赖 `sleep`**。
**一致性**：`completed` 才可查分块；`failed` 分块集为空并在分析结果中标注；`move-targets` 按同 `type` + 同 `embeddingModelId` 计算。

### 8.4 mock/real 一致性保障

- 两者共用 `shape.js` 规范化与 `errors.js` 码表；
- `test/real-adapter.test.js` 与 `test/mock-adapter.test.js` 调用**同一断言函数** `assertDocumentShape(doc)`、`assertMoveTaskShape(task)`（AC-R48）；
- mock 的失败必须给真实业务语义（409/429/5xx/能力缺失），不允许"永远成功"的简化。

---

## 9. 身份、权限与审计

### 9.1 身份传递（C-11）

1. 顶栏输入姓名（1–40 字符）+ 选择角色（`operator|reviewer|admin`）；前端存 `localStorage` 并 `PUT /api/config {operator:{name,role}}` 持久化到服务端 `config.json`；
2. 每个请求携带 `x-operator-name` / `x-operator-role`；**服务端以请求头为唯一身份来源**（不读 body 里的角色）；
3. 缺失/非法 → `401 E_IDENTITY_REQUIRED`；角色不足 → `403 E_ROLE_FORBIDDEN`；两者都写 `result:'denied'` 审计（`role.denied`）；
4. 审计记录 `actor`/`role` 取自请求头，`self_review = (uploader.name === actor)`；
5. **限制声明**（UI 与 README 必须写）：这是单机演示级身份，请求头可伪造，**不构成合规审计**。

### 9.2 权限落点（服务端强制，`requirement.md` §3.2）

| 端点组 | 最低角色 | 失败 |
| --- | --- | --- |
| 只读（config GET、kb GET、documents GET、chunks、analysis、ingest GET、audit GET、health） | 任意有效身份 | 401 |
| 上传/刷新/重试/分析（file/url/markdown、refresh、retry、analyze、mock advance/scenarios） | 任意有效身份 | 401 |
| 审核（review） | `reviewer` \| `admin` | 403 |
| 入库（ingest POST） | `admin` | 403 |
| 配置（PUT config 连接字段、config/test）、建库、设目标、mock reset | `admin` | 403 |

`audit GET` 的范围：`admin` 全量；`reviewer`/`operator` 仅本人 `actor` 参与的记录（响应含 `scope:'self'` 与 `scopeNote`，不返回全量 `total`）。

### 9.3 审计写入协议（两阶段，INV-3）

```js
async function withAudit({action, target, note, detail, actor}, fn) {
  const requestId = newId('req');
  await audit.append({ ...meta, requestId, phase:'intent', result:'pending' });   // 不可写 → 直接 500
  try {
    const out = await fn();
    await audit.append({ ...meta, requestId, phase:'result', result:'success', detail:{...} });
    return out;
  } catch (e) {
    await audit.append({ ...meta, requestId, phase:'result',
                         result: e.denied ? 'denied' : 'failed',
                         note, detail:{ code: e.code, message: e.message } });
    throw e;
  }
}
```
- 动作枚举（与 `requirement.md` FR-11 一致）：`config.change`、`mode.change`、`kb.create`、`kb.update_target`、`upload.file`、`upload.url`、`upload.markdown`、`parse.started`、`parse.completed`、`parse.failed`、`analysis.done`、`analysis.failed`、`review.approve`、`review.return`、`review.reject`、`review.reanalyze`、`review.resubmit`、`ingest.submit`、`ingest.done`、`ingest.failed`、`retry.parse`、`retry.ingest`、`state.reconcile`、`role.denied`、`transition.denied`；
- 系统自动动作（解析完成推进、分析）`actor='系统'`、`role='system'`，不借用用户身份。

### 9.4 脱敏

| 面 | 规则 |
| --- | --- |
| API 响应 | 凭据仅 `credentialMasked`（`••••` + 末 4 位）；`credentialSource` 只给来源 |
| 审计 | `detail` 经 `sanitize()`：删除键名匹配 `/key|token|secret|authorization|credential/i` 的字段 |
| 日志 | 单行 JSON：`{ts,level,method,path,status,ms,code,requestId}`；不含 body、不含头值 |
| 错误体 | 不拼接上游 `message` 中的 URL query；不含 `X-API-Key` |

### 9.5 审计不可用时的行为

- 写入失败（磁盘满/权限/注入故障）→ `500 E_AUDIT_UNAVAILABLE`，**业务动作不发生**（先 intent 后动作的顺序保证）；
- 无"降级为内存审计"（会破坏 append-only 语义）；
- 测试用 `WEKNORA_TEST_AUDIT_FAIL=1` 注入，断言：HTTP 500 + 状态未变 + `documents.json` 未增记录。

---

## 10. UI 实现方案

### 10.1 技术形态

- 纯静态三件套（`index.html` / `styles.css` / `app.js` + `copy.js`），无框架、无构建、无 CDN、无外部字体/图片；图标用内联 SVG `<symbol>`。
- 路由：`location.hash`（`#/connect`、`#/kb`、`#/kb/:id`、`#/kb/:id/upload`、`#/docs/:id?tab=xxx`、`#/audit`）。服务端**不需要** SPA fallback（深链是 hash），只需 `GET /` 返回 `index.html`。
- 状态：单一 `store` 对象 + `render()` 重绘；事件委托 `data-action`；无虚拟 DOM（本地数据量小）。
- 所有网络调用经 `api()`（自动附加身份头、统一错误信封 → 文案）。

### 10.2 视图与组件

| 视图 | 关键元素 | 主操作 |
| --- | --- | --- |
| `connect` | 地址 / 认证方式 / 凭据（密码型，保存后只显掩码）/ 模式分段 / 测试连接 / 7 步诊断列表 | 测试连接 |
| `kbs` | 库卡片或表格（名称、描述、文档数、待审核数、入库目标状态）、新建库表单、设目标 | 新建知识库（Admin） |
| `kb-detail` | 文档表：**阶段（L1）+ 准入（L2）两列独立**、筛选（准入/阶段/来源/关键词）、上传入口、行内主操作 | 上传文档 |
| `upload` | 三 tab（文件多选 / URL / Markdown 含 `status` 与字数）、逐条状态、预检拦截、上传后自动刷新 | 开始上传 |
| `doc-detail` | 顶部固定区（标题、来源/大小/上传人/时间、阶段+准入+风险+覆盖徽标、**唯一主操作**）+ 5 tab（概览/分块/分析/审核/审计） | 由状态机决定 |
| `audit` | 筛选（文档/人/动作/时间）+ 表格（时间、人·角色、动作、结果、来源、备注） | 无（只读） |

组件：`badge`（图标+文案+颜色三层）、`empty`（图标+标题+说明+主按钮）、`error-block`（三段式）、`skeleton`、`modal`（二次确认，动词按钮）、`toast`、`progress`、`tabs`、`table`（`data-label` 支持 390 卡片化）。

### 10.3 视觉落地（不逐像素复制原型）

- 直接采用 `design-spec.md` §3 的 token 值（色彩/字号/间距/圆角/阴影/层级/动效），复制到 `styles.css` `:root`；语义色映射固定（进行中=蓝、积压=浅蓝、需人处理/停滞=橙、失败=红、完成=绿、只读终态=灰）。
- 状态必须 **图标 + 中文文案 + 颜色** 三层（灰度可辨）；禁止只用颜色。
- 禁用按钮必须带行内原因（`title` 不够，要可见文字）。

### 10.4 六类状态落点（逐页最小覆盖）

| 视图 | 空 | 加载 | 错误 | 无权限 | 解析失败 | 停滞 |
| --- | --- | --- | --- | --- | --- | --- |
| connect | 未配置空表单 + "需要地址与凭据" | 诊断逐行 loading | 行内红 + 建议 | 非 Admin → 拦截提示 | — | — |
| kbs | "该空间还没有知识库" + 新建 | 卡片骨架 6 个 | 错误块 + 重试 | 403 → 整页无权限（**不渲染空列表**） | — | — |
| kb-detail | "这个库还是空的" / 筛选无结果 | 10 行骨架 | 错误块 + 重试 | 单库 403 整块替换 | 行内红 + `error_message` 摘要 | 行内橙/浅蓝 + 已静默/已等待 |
| upload | 未选文件（格式与上限取自配置） | 逐条进度 | 逐条红 + 重试 | 未连接 → 入口禁用 + 原因 | — | — |
| doc-detail | 分块未就绪 / 0 块(R1) / 分析未完成 / 未到审核 | 顶部先出 + tab 骨架 | 分段错误块（不整页白屏） | 拦截提示 | 失败条 + 失败阶段 + 主按钮=重试解析 | 静默条（积压/卡死文案不同） |
| audit | "暂无操作记录" + 说明 | 表格骨架 | 错误块 + 重试 | 范围提示条 | 记录中体现 | 记录中体现 |

### 10.5 轮询

- 单一 `Poller`（`Map<key,{timer,interval,fails}>`），同一资源只一个定时器；
- 节奏：`parsing|analyzing` 3s、`ingesting` 2s、`stalled` 10s；
- `document.hidden` 或路由切换 → `poller.stopAll()`；
- 连续失败退避 2/4/8/16/32/60s；连续 5 次失败 → 页面级错误块（不弹"未知错误"）；
- 页面标注"最后更新 HH:mm:ss"，不使用"实时"字样。

### 10.6 390 适配（不横向溢出）

- `@media (max-width: 767px)`：侧栏转抽屉、页面内边距 16、表格 `thead` 隐藏 + 行转卡片（`data-label` 左字段名右值）、主操作固定底部 64 + `safe-area-inset-bottom`、tab 横向滚动、弹窗全屏 sheet；
- 全局 `html,body{max-width:100%;overflow-x:hidden}` + 所有容器 `min-width:0`，长文件名 `word-break:break-all`；
- 阶段/准入始终两个独立徽标（卡片里两行），**不合并**。

### 10.7 明确不做的 UI（避免范围膨胀）

批量操作栏、概览页、独立诊断页、CSV 导出、分块编辑/启停/删除、豁免、领取锁、取消解析、删除文档/库、标题修正、阶段树、原文预览、真实模式切换的"能力矩阵页"（降级为 connect 页摘要）。

### 10.8 演示数据标识（三层，缺一不可）

1. 顶栏常驻高对比"演示数据"徽标（不可关闭）；
2. 列表/详情区水印式提示条"以下内容来自内置示例，不会写入任何真实实例"；
3. 审计表 `来源` 列显示"演示"，且每条记录 JSON 带 `source:'mock'`。

---

## 11. 验证计划（测试方案）

> 本节是**计划**。所有结果由实现/测试节点真实运行后写入 `test-report.md`；本节点未执行任何用例。

### 11.1 命令与判定

| 命令 | 期望 | 说明 |
| --- | --- | --- |
| `npm test` | 退出码 **0** | 等价 `node --test test/`（Node ≥20 自动发现 `*.test.js`） |
| `npm start` | 打印 `http://127.0.0.1:3000  mode=mock` | 人工走查入口 |
| `PORT=0 node src/server.js` | 打印实际端口 | 冒烟/CI 用 |
| `node --test test/api-e2e.test.js` | 退出码 0 | 单文件调试 |

- 不使用 `--test-skip`；任何 `not ok` 必须写进报告，**不得删除用例让它变绿**。
- 每用例独立 `WEKNORA_DATA_DIR=fs.mkdtemp(...)`，`after()` 清理；禁止写仓库 `.data/`。

### 11.2 用例分层与断言要点

| 文件 | 覆盖 | 关键断言 |
| --- | --- | --- |
| `config-store.test.js` | 原子写、`0600`、掩码、env 覆盖、目录隔离、并发写 | 读回不含明文 key；`statSync().mode & 0o777 === 0o600`；20 并发写后 JSON 可解析；env 优先于文件 |
| `state-machine.test.js` | §6.2 每条合法边 + §6.3 守卫顺序 + 非法边 + 备注长度 + 角色 | 24 条合法迁移逐条通过（含 B-1 新增的 `analyzing→returned`/`analyzing→rejected`）；8 类非法迁移返回 `409` 且 `allowedActions` 非空；备注 9 字 → `E_NOTE_REQUIRED`；operator approve → `403` |
| `analysis.test.js` | R1/R3/R5/R6/R9/R10、覆盖率封顶、确定性、阈值参数化 | 0 块 → `high`+R1；乱码 → R6 带 `chunkId`；300 块 → `ratio=0.6667` 且 `risk!=='low'` 之外还须 `=== 'medium'`（无其他 warning 时）；同输入两次 `deepEqual`（去 `analyzedAt`）；改 `maxChunkChars=100` → R3 触发 |
| `mock-adapter.test.js` | 场景码、推进（手动/定时）、409、`move` 成功/失败/目标解析中、`no_target`、0 块、乱码、超上限 | `advance({steps:99})` 后 `completed`；重复上传 409；`move_failed` → 任务 `failed`；`move_target_parsing` → 任务完成但目标 `processing` |
| `real-adapter.test.js` | fake HTTP 契约（AC-R47/R48） | 路径/方法/`X-API-Key`/multipart 字段与文件名；成功信封解析；`move` + 进度解析；401/403/404/409/429/500/超时/拒连逐项归一；`move-targets` 返回 404 → `E_CAPABILITY_UNSUPPORTED` 且**不返回空数组**；与 mock 同一 `assertDocumentShape` 通过 |
| `api-e2e.test.js` | 真实 server（`PORT=0`）+ `fetch` 全链路 | 建库 → 上传（file/url/markdown）→ 刷新推进 → 分析 → 退回（缺备注 400 / 正常 200）→ 重新分析 → 重新提交 → 通过 → 入库（reviewer 403 / 无目标 422）→ Admin 入库 → 轮询 `confirmed` → 审计 ≥8 条且字段齐全；越权/非法迁移/无目标/重复入库/`E_IDENTITY_REQUIRED` 全覆盖；`GET /` HTML 不含完整 key；`/api/audit` 无写方法（`PUT/DELETE` → 404/405） |
| `ui-smoke.test.js`（建议） | 静态资源与关键文案 | `GET /` 200 且含 `演示数据`；`/styles.css`、`/app.js` 200；HTML 不含 `x-api-key` 明文；390 相关媒体查询存在 |

### 11.3 测试基础设施

- `helpers/server.js`：`startServer({env})` → `{baseUrl, close}`；内部 `spawn`/`import` 皆可（推荐直接 `import` `createServer` 以便共享 `adapter` 注入）。
- `helpers/fake-upstream.js`：`http.createServer` 记录 `{method,url,headers,body}`；按用例编程响应（含延迟以测超时）；`requests` 数组供断言"未发起请求"（AC-R04）。
- 确定性：mock 一律用 `POST /api/mock/advance`；**唯一允许的等待**是 `MOCK_STAGE_MS=20` 下的短轮询（<500ms），且断言必须容忍"已推进"而非"恰好推进几步"。
- 时间类断言（停滞）：直接注入 `lastActivityAt = now - stallAfterMs - 1`（通过 `advance` + 场景构造），**不用 sleep**。

### 11.4 AC-R → 用例映射

| AC-R | 用例 | 判定方式 |
| --- | --- | --- |
| R01–R02 | `package.json` 静态断言 + 启动冒烟 | 自动化 |
| R03 | `GET /` + config 空态；`configured=false` | 自动化 + 人工 |
| R04 | fake upstream 计数为 0 + 400 诊断 | 自动化 |
| R05 | 响应体/HTML 不含明文 key；`credentialMasked` 形如 `••••a1b2` | 自动化 |
| R06 | `source:'mock'` 出现在响应与审计；HTML 含水印 | 自动化 + 人工 |
| R07–R10 | e2e：空库文案字段、建库 201、非法目标 400、目标展示 | 自动化 + 人工 |
| R11–R15 | e2e 三种上传、409、413/上限值 | 自动化 |
| R16 | 未配置 → `503 E_NOT_CONFIGURED`（非"上传失败"） | 自动化 |
| R17–R21 | e2e 推进、`parse_failed`、`retry.parse`、停滞标记、`state.reconcile` | 自动化 |
| R22–R28 | 分块分页、R1/R6、覆盖率、确定性、拉取失败停 `analyzing` | 自动化 |
| R29–R34 | 通过/越权/备注/退回/重提交/非法迁移 | 自动化 |
| R35–R39 | 角色、无目标、happy、失败重试、D4 `target_parsing` | 自动化 |
| R40–R42 | 审计条数与字段、无改写路由、无凭据 | 自动化 |
| R43–R46 | 390 无横向滚动、异常文案、空态、键盘 | **人工**（截图存证，报告注明"人工检查，无自动化断言"） |
| R47–R48 | fake HTTP 契约、mock/real 同构 | 自动化 |

### 11.5 人工检查清单（写入 `test-report.md`）

1. `npm start`（默认 mock）→ 浏览器打开；顶栏"演示数据"徽标可见；
2. 走通：建库 → 上传（文件/URL/Markdown）→ 观察自动推进 → 分析 tab → 退回（缺备注被拦）→ 重新分析 → 通过 → 确认入库 → 审计 ≥8 条；
3. DevTools 390×844：connect / kbs / upload / doc-detail / audit 五页无横向滚动条，主操作可达，阶段与准入仍为两个徽标；
4. 异常场景：`MOCK_SCENARIO=parse_failed`、`stalled`、`no_target`、`auth_401` 各启动一次，确认中文三段式文案与下一步动作；
5. 键盘：Tab 到"通过"并回车，二次确认弹窗内回车提交。

### 11.6 未验证范围（必须在报告中原样写出）

| 编号 | 未验证 | 原因 |
| --- | --- | --- |
| V1 | 真实 `GET /knowledge/:id`、`move`、`move-targets`、`chunks` 的真实行为与字段 | 环境无实例（D6） |
| V2 | 真实 Key 权限（`manage_kbs`/`ingest`/`retrieve`）与 401/403 归类 | 同上 |
| V3 | 390/视觉/对比度/键盘的真实浏览器表现 | 仅人工检查，无自动化 |
| V4 | 性能（PRD AC-57–60） | 本轮不做测量 |
| V5 | 平台级 Key 需 `X-Tenant-ID` 的真实链路 | 未联调 |

### 11.7 失败处理策略

- 只修失败项；不通过"放宽断言/删除用例/加 skip"转绿；
- 若失败暴露设计缺陷（如 AC-R26 不可构造），先改本文件对应条款并说明，再改代码；
- 报告必须记录失败→修复→重跑的完整命令序列与退出码。

---

## 12. 实施顺序（最小切片）

| 里程碑 | 内容 | 完成判据（可运行） |
| --- | --- | --- |
| **M0 骨架** | `package.json`、`.gitignore`、`src/server.js`、`json-store`、`repos`、`/api/health`、`/api/config` GET/PUT、静态托管 | `PORT=0 npm start` 可起；`config-store.test.js` 绿；`curl /api/health` → `{ok:true}` |
| **M1 mock 数据面** | mock adapter（种子+引擎+场景）、KB 列表/建库/设目标、三种上传、文档列表/详情/refresh/chunks | `mock-adapter.test.js` 绿；e2e 到 `awaiting_review` |
| **M2 分析与状态机** | `analysis.js`、`state.js` 全表、`/analyze`、`/review`、`/retry`、审计两阶段 | `state-machine.test.js`、`analysis.test.js` 绿；e2e 退回/重审/通过 |
| **M3 入库与审计查询** | `checkTarget`、`/ingest` POST/GET、D4 轮询、`/api/audit` 折叠查询 | `api-e2e.test.js` 全链路绿（含 `target_parsing`） |
| **M4 real adapter + UI + 文档** | `real.js`、fake upstream 契约测试、`public/*` 全部视图与 390、README/implementation/test-report | `npm test` 退出码 0；人工走查 5 步通过 |

依赖关系：M1 依赖 M0 的存储与 identity 中间件；M2 依赖 M1 的 `getDocument`/`listChunks`；M3 依赖 M2 的 `approved` 态；M4 的 real adapter 可在 M1 后并行开发（接口已冻结）。

---

## 13. 接口影响评估

### 13.1 仓库层面：全新增，无破坏性变更

| 维度 | 影响 | 说明 |
| --- | --- | --- |
| 既有代码 | **无** | 仓库当前只有 9 份文档，无 `src/`、无 `package.json`、无 CI 配置 |
| 既有 API/客户端 | **无** | 无对外契约可破坏 |
| 已批准文档 | **零改动** | `docs/product/*`、`docs/ux/*` 不修改（N10）；本文件在工作区根目录，不进仓库 |
| 新增运行时依赖 | **0** | 仅 `package.json` 的 `scripts`/`engines` |
| 新增本地状态 | `.data/`（gitignore） | 含 `config.json`（凭据）、`documents.json`、`audit.jsonl` |
| 端口 | 新增监听 3000（可配） | 本地单机 |

### 13.2 契约冻结清单（下游不得改名）

`/api/health`、`/api/config`(GET/PUT)、`/api/config/test`、`/api/knowledge-bases`(GET/POST)、`/api/knowledge-bases/:id`(PUT)、`/api/knowledge-bases/:id/documents`(GET)、`.../documents/file|url|markdown`(POST)、`/api/documents/:id`(GET)、`/api/documents/:id/refresh`(POST)、`/api/documents/:id/chunks`(GET)、`/api/documents/:id/analysis`(GET)、`/api/documents/:id/analyze`(POST)、`/api/documents/:id/review`(POST)、`/api/documents/:id/retry`(POST)、`/api/documents/:id/ingest`(GET/POST)、`/api/audit`(GET)、`/api/mock/{scenarios,advance,reset}`。

错误码清单（§5.2）与状态枚举（§6.1）同为冻结项：测试节点按码断言，实现不得临时改名。

### 13.3 对 WeKnora 上游的影响

| 维度 | 影响 | 缓解 |
| --- | --- | --- |
| 调用面 | 11 个端点（其中 5 个写：建库、三种上传、move） | 写操作仅由用户显式动作触发，无后台任务 |
| Key 权限 | 需 `manage_kbs`（建库/列表）、`ingest`（上传/解析/move）、`retrieve`（分块读取） | README 写明；缺失时以 401/403 可读文案暴露 |
| 频度 | 文档详情 3s、入库 2s 轮询（仅页面可见时） | 页面隐藏即停；无服务端轮询 |
| 破坏性 | `move` 会把文档移出隔离库（不保留副本）；`reparse` 会删除内容重建 | 确认弹窗复述；`ingesting` 期间禁止重复提交 |
| 幂等 | 上传超时**不做**服务端对账（PRD F08 不在 P0），改为：超时即 `E_TIMEOUT` + 提示"结果可能已成功，请刷新列表确认" | 与 PRD 的差异登记为 SD-08（不做 `keyword` 反查），避免"幽灵记录"未被解决的错觉 |
| 限流 | 429 → 直接返回 `E_RATE_LIMIT_429`，前端退避提示 | 不做服务端自动重试（仅 GET 2 次） |

### 13.4 交付物影响

| 文件 | 动作 |
| --- | --- |
| `README.md` | **重写**（现为 23 行占位）：启动、mock/real、env 表、Key 权限、限制清单、已知未验证 |
| `package.json` / `.gitignore` | 新增 |
| `implementation.md` / `test-report.md` | 新增（实现/测试节点产出） |
| `docs/**` | 不动 |

---

## 14. 风险与对策

| 编号 | 风险 | 等级 | 触发信号 | 对策 | 验证点 |
| --- | --- | --- | --- | --- | --- |
| RK-01 | 零依赖 multipart 解析在二进制/中文名/边界字符串上出错 | 中 | 上传大 PDF 后文件被截断，或文件名乱码 | 只按 boundary 切片；`\r\n` 规范化；单测覆盖中文名、二进制含 `0x0d0a`、文件名含 `boundary` 片段 | `multipart` 单测 + e2e 上传字节长度断言 |
| RK-02 | mock 与 real 行为漂移 | 高 | mock 全绿、真实首次即失败 | 共享 `shape.js`/`errors.js`；同构断言函数；mock 失败也给真实码 | AC-R47/R48 |
| RK-03 | 真实实例缺 `move`/`move-targets`/`preview` | 高 | 能力探测 `false` | `E_CAPABILITY_UNSUPPORTED` + 功能禁用并说明；**不伪造成功** | real adapter 404 用例 |
| RK-04 | `move-targets` 恒为空 → 永远无法入库 | 高 | 设目标时提示"embedding 不一致" | 建库/设目标前置校验 + 具体原因；README 说明需同 embedding | AC-R36 + 人工 |
| RK-05 | D4 判据被实现成"存在即入库" | 高 | 目标库仍在解析却显示已入库 | 守卫 G-D4 单点实现；`target_parsing` 派生标记；e2e 断言停留 | AC-R39 |
| RK-06 | 时间相关测试不稳定（停滞/推进） | 中 | CI 偶发红灯 | 手动 `advance` + 注入过期时间戳；阈值可配；仅 20ms 短等待 | 连跑 10 次 `npm test` 全绿 |
| RK-07 | 请求头身份可伪造 | 中 | —— | 明示"非合规审计"；`role.denied` 留痕；README/UI 双处声明 | 文档核对 |
| RK-08 | 审计写失败仍产生副作用 | 高 | 磁盘满后状态已变查不到记录 | `intent` 先写；失败即 500 且不动作；故障注入用例 | AC-R41 附加用例 |
| RK-09 | 20MB 上传全量入内存 | 低 | 大文件下 RSS 飙高 | `Content-Length` 预检 + 实际字节二次校验；超限立即 413 | 413 用例 |
| RK-10 | 默认 mock 被误当真实 | 中 | 演示数据用于真实决策 | 三层标识（§10.8）+ README 首段声明 | AC-R06 |
| RK-11 | 状态机实现与文档漂移（多一条边/少一个守卫） | 高 | 非法迁移被放行 | 迁移表单一数据源 + 逐边单测（含 8 类非法） | `state-machine.test.js` |
| RK-12 | 覆盖率与风险封顶口径被"优化" | 中 | 66.7% 覆盖率却给 `low` | 常量具名、单测写死期望值、快照含 `analyzerVersion` | `analysis.test.js` |

---

## 15. 文档矛盾落地与新增决策

### 15.1 上游已裁决项（C-01~C-11）在本设计中的落点

| 编号 | 裁决 | 本设计落点 |
| --- | --- | --- |
| C-01 | 默认 mock | §2.1 env 默认值；§10.8 三层标识 |
| C-02 | 三角色 | §9.1/§9.2；无 `viewer` 枚举 |
| C-03 | 11 态命名 | §6.1（`awaiting_review`/`returned`/`confirmed` 等，禁用 `pending_review`/`published`/`changes_requested`） |
| C-04 | D4 入库判据 | §6.2 `ingest:poll`、§6.3 G-D4、§5.4 `targetParsed` |
| C-05 | 不实现豁免 | 无 `waived` 字段与入口；`approve` 有 blocker 一律 422 |
| C-06 | 不做领取锁/四眼 | 无 `in_review` 独占；仅 `self_review` 标记 |
| C-07 | 不做分块编辑/批量/取消/删除 | §10.7；无对应端点 |
| C-08 | 不做概览页/独立诊断页/CSV | §10.7；诊断并入 connect 页 |
| C-09 | 三常量 | §7.3；`limits` 可配，默认 200/80/50 |
| C-10 | `cancelled` 并入 `parse_failed` | §6.1 `parse_failed` 进入条件 |
| C-11 | 请求头身份 + 服务端校验 + 持久化 | §9.1 |

### 15.2 本设计新增的 8 项决策（SD，实现时按此落地并写入 `implementation.md`）

| 编号 | 问题（上游未定或不自洽） | 决策 | 理由 |
| --- | --- | --- | --- |
| SD-01 | 上游 401/403 与本地身份 401/403 冲突 | 上游鉴权失败映射 `E_AUTH_401`/`E_FORBIDDEN_403` 且 HTTP 为 **502**；本地身份仍 401/403 | AC-R30/R35 断言"角色不足 → 403"；不区分会让用户误读为"我没有本系统权限" |
| SD-02 | `PUT /api/config` 是 Admin 专属，但操作人姓名/角色需"持久化到本地配置" | 同一端点内**字段级授权**：仅 `{operator}` → 任意有效身份可改（自我声明）；含 `endpoint/authMode/credential/mode/limits` → 仅 Admin | 否则 operator 无法改自己的名字，与 §3.3 持久化要求冲突 |
| SD-03 | AC-R26（低覆盖时通过应 422）与迁移表（低覆盖到不了 `awaiting_review`）不可同时成立 | `approve` 对 `analyzing + partial + ratio<min` 返回 **422 `E_COVERAGE_TOO_LOW`**（状态不变）；其余不可达状态仍 409 | 同时满足验收项与迁移表；错误码语义更准确 |
| SD-04 | R6 的"异常语种字符占比 > 40%"未定义字符集 | 目标集 = CJK + ASCII 可见 + 全角标点 + 空白；其余计非目标 | 规则必须确定、可复现，否则 AC-R27 无法判定 |
| SD-05 | mock 场景如何在不改全局 env 的前提下按文档注入（测试需要） | 支持 `x-mock-scenario` 请求头与 multipart `scenario` 字段；优先级：请求头 > 字段 > env | 让 E2E 在同一进程内构造 `garbled`/`empty_doc`/`move_failed` 等，避免多进程起停 |
| SD-06 | mock 远端态重启后与 `documents.json` 失配 | mock 态落盘 `mock-state.json`；`reset` 删除并重播种 | 避免"本地记录指向不存在的远端 id"幽灵记录 |
| SD-07 | AC-R33 要求"重新分析 → 重新提交审核"两条审计，但 `/review` 的 `decision` 枚举无 `resubmit` | `review` 增加 `decision:'resubmit'`（附加，不新增路径）；`returned` 触发 `analyze` 且分析达标时，一次性写 `review.reanalyze` + `review.resubmit` | 端点集合"可增加不可改名"；两条审计可被判据观察到 |
| SD-08 | PRD F08 要求上传超时后 `keyword` 对账，任务书 P0 未含 | **不做对账**；超时返回 `E_TIMEOUT` + 明确提示"可能已成功，请刷新列表确认"，并写 `upload.*` 失败审计 | 避免为未列入 P0 的能力写半成品；同时不隐瞒"结果未知"风险 |

> 以上 8 项均不改变已批准文档，也不扩大范围；实现节点须在 `implementation.md` 逐条记录"已落地/未落地及原因"。

### 15.3 与 PRD 的刻意偏离（汇总，供评审一眼看完）

| PRD 要求 | 本轮 | 依据 |
| --- | --- | --- |
| 默认 real（§11.4） | 默认 mock | 任务书 + C-01 |
| 4 角色含 Viewer | 3 角色 | C-02 |
| 20 态 | 11 态 | C-03 |
| 领取锁/RR1/RR2/RR4 | 不做 | C-06 |
| 分块编辑/启停/删除 | 不做 | C-07 |
| 豁免通过（AC-36） | 不做，有 blocker 一律拒 | C-05 |
| 批量（AC-43） | 不做 | N3 |
| 上传对账（AC-16/F08） | 不做，改为可读超时提示 | SD-08 |
| 概览/诊断页/CSV 导出 | 不做 | C-08 |
| 真实联调（AC-44） | 不做 | D6 |

---

## 16. 交付物与完成定义

### 16.1 本节点

| 交付物 | 状态 |
| --- | --- |
| `design.md`（本文件，运行工作区根目录） | **已产出** |
| 仓库代码/文档改动 | **无**（`docs/**` 零改动，`git status --porcelain` 为空） |

### 16.2 下游节点（实现/测试）必须补齐

| 交付物 | 内容 |
| --- | --- |
| 代码 | `src/**`、`public/**`，提交到 `feature/requirement-3-20261212-2142` |
| `package.json` | `start`/`test` 脚本；`engines.node>=20`；无运行时依赖 |
| `.gitignore` | `node_modules/`、`.data/`、`.agentflow/`、`tmp/`、`*.log` |
| `README.md` | 重写：安装/启动、mock 与 real 配置、env 表、Key 权限、**限制**（无真实联调/单机身份非合规/无批量/无分块编辑/无对账） |
| `test-report.md` | 命令、退出码、用例数（pass/fail）、关键日志、**未验证范围 V1–V5**、人工检查项声明 |
| `implementation.md` | C-01~C-11 + SD-01~SD-08 的落地情况与取舍 |
| MR 描述 | 测试命令与结果摘要；说明"mock 默认可演示、真实实例待联调" |

### 16.3 DoD（下游验收口径）

1. `npm test` 退出码 0，且 §11.4 中标注"自动化"的 AC-R 均有对应用例；
2. `npm start`（默认 mock）人工走通：建库 → 上传 → 解析 → 分析 → 退回 → 重审 → 通过 → 确认入库 → 审计；
3. README / test-report / implementation 三份文档与实际一致（命令可复制执行）；
4. diff 自查：未改 `docs/**`、未提交 `.agentflow/`/`.data/`/`node_modules/`、无凭据；
5. 报告中不得出现"未执行却声称通过"。

---

## 17. 本节点交付说明

| 项 | 状态 |
| --- | --- |
| 已读输入 | `decisions.md`、`docs/product/requirement.md`、`docs/product/design.md`、`docs/ux/flows.md`、`docs/ux/design-spec.md`、`docs/ux/prototype/index.html`、上游 `requirement.md`（clarify，714 行）、本节点任务书 |
| 运行形态与目录结构 | 已完成（§2，零依赖、24 文件清单、env 表、启动自检） |
| 分层与模块职责 | 已完成（§3，四层 + 4 条不变量 + 关键函数签名） |
| 数据模型与持久化 | 已完成（§4，6 个文件、4 个 schema、原子写、两阶段审计、迁移） |
| 内部 API 契约 | 已完成（§5，24 端点 + 错误码→HTTP 映射 + 响应样例 + multipart 规格 + 诊断结构） |
| 状态机 | 已完成（§6，11 态 + 迁移表 + 守卫求值顺序 + `allowedActions` + 刷新伪代码） |
| 分析引擎 | 已完成（§7，6 规则 + 归一化 + 语种集 + 风险/覆盖率 + 拉取与确定性） |
| 适配器 | 已完成（§8，统一语义 + 4 个规范化对象 + real 端点/错误归一/能力探测 + mock 种子/场景/引擎 + 一致性保障） |
| 身份/权限/审计 | 已完成（§9，请求头身份 + 端点角色表 + 两阶段审计 + 脱敏 + 失败行为） |
| UI 方案 | 已完成（§10，6 视图 + 组件 + token 落地 + 六类状态 + 轮询 + 390 + 不做清单 + 演示标识） |
| 验证计划 | 已完成（§11，命令/退出码 + 6 个测试文件 + 基础设施 + AC-R 映射 + 人工清单 + 未验证范围） |
| 实施顺序 | 已完成（§12，M0–M4 与门禁） |
| 接口影响 | 已完成（§13，仓库/契约/上游/交付物四维，含 SD-08 的对账差异） |
| 风险 | 已完成（§14，RK-01~RK-12 含触发信号与验证点） |
| 文档矛盾落地 | 已完成（§15，C-01~C-11 落点 + SD-01~SD-08 + 刻意偏离汇总） |
| 代码/测试执行 | **本节点未执行**（不写代码、不跑测试、不连实例）；`test-report.md` 由下游产出 |
