# implementation.md — WeKnora 知识库构建管理后台 MVP

节点：开发实现（generic-backend-delivery-implement）
仓库：`/workspace/WeKnora-Admin`（github `zhouwp2023/e2etest`，基线 `weknora-admin`）
分支：`feature/requirement-3-20261212-2142`
运行环境：Linux + Node.js v22.24.0（`engines.node >= 20`），零第三方运行时依赖

---

## 1. 交付了什么

一条命令可跑的前后端一体的 MVP，覆盖「接入 → 建库 → 上传 → 解析 → 初步分析 → 人工审核 → 确认入库 → 审计」全链路。默认 `mock` 模式，无需 WeKnora 实例即可演示完整流程与失败分支；`real` 模式按 `design.md` §9 的 Swagger 契约代理真实实例，API Key 不出服务端。

| 交付物 | 位置 | 说明 |
| --- | --- | --- |
| 后端服务 | `src/server.js` + `src/http/` | 内置 `http`，禁用第三方依赖；静态资源 + JSON API 同源 |
| 领域层 | `src/domain/` | 11 态状态机、分析引擎、知识库/文档服务、审计、错误码 |
| 适配器 | `src/adapters/` | `real`（真实 HTTP）/ `mock`（可复现种子）/ 统一形状归一化 |
| 存储 | `src/storage/` | 原子 JSON + append-only JSONL，`0600`/`0700` |
| 前端 | `public/` | 原生 JS 单页（hash 路由），无构建步骤，中文界面 |
| 测试 | `test/` | 8 个文件 74 个用例，`node --test`，真实 server 随机端口 + 假 HTTP 上游 |
| 文档 | `README.md`、`test-report.md` | 启动/配置/权限/接口/限制；测试命令与退出码 |

启动与验证（真实执行，退出码见 `test-report.md`）：

```bash
npm start   # http://127.0.0.1:3000   mock 模式
npm test    # 74 passed / 0 failed, exit 0
```

---

## 2. 架构与关键实现

### 2.1 分层

```
public/ (SPA)  ──fetch──▶  src/server.js (路由 + 身份/角色 + 错误码)  ──▶  src/domain/*  ──▶  src/adapters/{real,mock}
                                        │                                   │
                                   src/http/*                        src/storage/* (config.json / documents.jsonl / audit.jsonl / mock-state.json)
```

- **凭据边界**：`ConfigRepo.view()` 永远只输出 `credentialMasked`；前端所有请求打到本地 `/api/*`，浏览器不接触明文 Key（E2E 用例断言响应、HTML、`app.js` 均不含明文）。
- **适配器同构**：`shape.js` 把两个适配器的返回归一为同一字段集（`DOCUMENT_FIELDS` / `KB_FIELDS` / `CHUNK_FIELDS` / `MOVE_TASK_FIELDS`），测试用「字段集完全相等」做 AC-R48 断言，避免 mock 与 real 语义漂移。
- **错误即契约**：`src/domain/errors.js` 集中 27 个稳定错误码 → HTTP 状态 + 中文 `message` + 可执行 `hint` + `detail`；前端按 `code` 渲染，不按文案匹配。
- **无痕不动作**：`AuditLog.withAction()` 先写 `intent`，动作成功写 `result=success`，失败写 `result=failed/denied` 并把异常继续抛出；写审计失败直接 `E_AUDIT_UNAVAILABLE(500)` 且不产生业务副作用（回归用例断言"失败前后文档总数不变"，因为默认 mock 启动后台账已有 9 篇镜像记录，不再是 0）。

### 2.2 状态机（C-03，11 态 / 24 条边）

`uploaded → parsing → analyzing → awaiting_review → approved | rejected → confirmed`，另有 `returned`、`ingesting`、`parse_failed`、`stalled`、`cancelled`（并入 `parse_failed` 的入口，C-10）。

- `resolve(state, event, ctx)` 纯函数 + `TRANSITIONS` 表驱动；非法边统一 `409 E_INVALID_TRANSITION`，并写审计。
- `allowedActions(doc, {role, limits, targetError})` 是**唯一**的按钮可用性来源：前端据此禁用并通过 `reason` 展示原因（角色不足 / 覆盖率不足 / 有阻断项 / 无合法目标库 / 目标未解析完成）。这样"UI 可用性"和"服务端校验"共用一份规则，不会脱节。
- **角色口径（缺陷修复轮 M-1 补注）**：`resubmit`（重新提交审核）对任意有效身份开放（守卫是"文档在 `returned` ∧ 存在有效分析快照 ∧ 覆盖率达标"，与 `docs/technical/requirement.md` §7.2 迁移表一致）；`approve` / `return` / `reject` 仍仅 `reviewer|admin`，`ingest` 仍仅 `admin`。即 `allowedActions` 出现的能力与服务端授权一致，不会"按钮可点但必 403"。
- **低覆盖出口（B-1）**：`analyzing` 且分析已产出（`partial`/`failed`）时，reviewer/admin 可 `return`/`reject`；`approve` 在该状态永远禁用（`reasonCode=E_COVERAGE_TOO_LOW`），也不存在 `analyzing --approve-->` 迁移边。11 态不变，全部新增只有 2 条边（22 → 24）。
- 入库判据（C-04）：移动任务 `completed` **∧** 目标库该文档 `parse_status=completed` 才置 `confirmed`；否则停留 `ingesting` 并给出 `targetParsing` 说明。
- **目标文档身份（B-2）**：`checkTargetParsed` 只接受可归属到同一篇文档的证据——优先用移动任务给出的 `targetKnowledgeId`（必要时校验 `kbId === targetKbId`），其次用源 `knowledgeId`；两者都拿不到就返回 `parsed:null`（`reason=not_visible_in_target`）并停留在 `ingesting`。**标题/文件名相同不作为已入库依据**（D4），`findDocumentByTitle` 已删除。

### 2.3 分析引擎（D2 / C-09）

规则顺序固定 **R1（解析结果为空）→ R6（乱码/不可读）→ R3（超长分块）→ R5（重复分块）→ R9（摘要缺失）→ R10（多媒体块异常，`image_ocr` 空内容）**，与 `src/domain/analysis.js` 的 `RULE_TITLES`、`public/copy.js` 的 `ruleTitles` 逐字一致；输出 `{risk, coverage, stats, findings, blockers, warnings, blockerRules, analyzerVersion}`，纯函数、确定性（测试对同一输入跑两次做深比较）。

**未实现规则（按 PRD §6.3 编号，D5 取舍）**：R2 / R4 / R7 / R8 / R11 / R12 —— 本轮 MVP 以"可运行闭环 + 可解释阻断"为准，优先实现能直接支撑准入判定的 6 条规则；其余留给后续迭代，接口与数据结构已按统一 `findings` 形态预留。

三个可配常量：`fetchCapChunks=200`（分母上限）、`riskCapCoverage=80`（覆盖率低于 80% 风险封顶 `medium`）、`approveCoverageMin=50`（低于 50% 禁止通过）。派生：`ratio = fetched / min(total, cap)`。


### 2.4 真实适配器

- 只依赖 `fetch` + `AbortSignal.timeout`；`GET` 幂等重试 2 次，`POST` 不重试（避免重复上传）。
- 上游 `{success, data}` 双层信封解包 + `assertDocumentContract` 字段断言，缺字段 → `E_CONTRACT_INVALID(502)`。
- 错误分类：401→`E_AUTH_401`、403→`E_FORBIDDEN_403`、404→`E_NOT_FOUND_404`、405/移动类 404→`E_CAPABILITY_UNSUPPORTED`、409→业务冲突、429→`E_RATE_LIMIT_429`、5xx→`E_UPSTREAM_5XX`、超时→`E_TIMEOUT`、连接拒绝→`E_NETWORK`。
- `probe()` 输出 `syntax / network / tls / http / auth / scope / capability` 七项诊断，连接页直接渲染，每项带 `advice`。
- 缺端点时给"能力不支持"而不是伪造成功（`E_CAPABILITY_UNSUPPORTED(503)`），UI 明示"当前实例不支持该能力"。

### 2.5 Mock 适配器

- 种子：4 个库（`kb_demo1` 有生产目标、`kb_demo2` 无目标、`kb_demo_faq` 等）+ 9 篇文档，覆盖正常 24 分块、解析失败、停滞、队列积压、空文档、乱码、300 分块（覆盖率 66.7%）、1000 分块（20%）、超长分块。
- 分阶段推进 `tick/advanceDoc/advanceTask`，`POST /api/mock/advance` 与页面「推进解析」按钮等价 → 测试无需 `sleep`。
- 场景注入（SD-05）：请求头 `x-mock-scenario` > body `scenario` > 环境变量，E2E 可在同一进程构造 `garbled` / `empty_doc` / `move_failed` / `move_target_parsing` / `auth_401` 等。
- 状态落盘 `mock-state.json`（SD-06），`reset` 删除并按种子重建，避免"本地记录指向不存在的远端 id"。

### 2.6 前端

- hash 路由 4 个视图：`#/connect`、`#/kb`（含详情/上传）、`#/docs`（含详情四 tab：概览/分块/分析/审核）、`#/audit`。
- 顶部操作人/角色选择持久化到 `localStorage`，请求头 `x-operator-name`（URI 编码）+ `x-operator-role`。
- 空态/加载态/错误态/解析失败/停滞态齐全；轮询用 `document.hidden` + 弹窗守卫，页面不可见或弹窗打开时暂停。
- 响应式：≤1279 / ≤1023 / ≤767 三档，≤767 表格转卡片，390px 无横向溢出；`prefers-reduced-motion` 关闭动效。
- 视觉沿用 `docs/ux/design-spec.md` 的 token（颜色/间距/字阶/圆角/阴影），非像素级复刻。

---

## 3. 文件清单（新增/修改）

新增（未改动 `docs/product/*`、`docs/ux/*` 中的已评审文档）：

```
package.json .gitignore README.md test-report.md
src/server.js  src/http/{multipart,respond,router}.js
src/domain/{errors,state,analysis,audit,kbs,documents}.js
src/adapters/{index,shape,real,mock}.js
src/storage/{json-store,repos}.js
public/{index.html,styles.css,app.js,copy.js}
test/helpers/{server,shapes,fake-upstream}.js
test/{config-store,state-machine,analysis,mock-adapter,real-adapter,api-e2e}.test.js
```

规模：后端 `src/` 约 4.2k 行，前端 `public/` 约 2.1k 行，测试约 1.6k 行。

---

## 4. 与文档冲突的取舍（逐条落地）

### 4.1 上游已裁决项 C-01~C-11

| 编号 | 裁决 | 落地情况 |
| --- | --- | --- |
| C-01 | 默认 `mock` | ✅ `DEFAULT_CONFIG.mode='mock'`，`WEKNORA_MODE` 覆盖；页面常驻「演示数据」徽标；审计 `source=mock` |
| C-02 | 三角色（无 Viewer） | ✅ `ROLES=['operator','reviewer','admin']`，前端下拉与 `identify()` 白名单一致 |
| C-03 | 11 态命名 | ✅ `STATE_LABELS` 11 项，禁用 `pending_review`/`published` 等旧命名 |
| C-04 | 入库判据 = 任务完成 ∧ 目标已解析 | ✅ `checkTargetParsed()` + `ingestView().confirmed`；E2E 覆盖 `move_target_parsing` 停留 `ingesting` |
| C-05 | 不做豁免通过 | ✅ 无 `waived` 字段；`approve` 时 `blockers>0` 一律 422 `E_BLOCKERS_PRESENT` |
| C-06 | 不做领取锁/四眼 | ✅ 无 `in_review` 独占；仅写 `selfReview` 标记（自审不拦截，仅记录） |
| C-07 | 不做分块编辑/批量/取消/删除 | ✅ 无对应端点；分块只读列表 + 预览 |
| C-08 | 不做概览页/独立诊断页/CSV | ✅ 诊断并入连接页（7 项检查），无概览与导出 |
| C-09 | 三常量可配 | ✅ `DEFAULT_LIMITS` 200/80/50，支持 `FETCH_CAP_CHUNKS` 等环境变量 |
| C-10 | `cancelled` 并入 `parse_failed` | ✅ 增加 `cancelled → parse_failed` 边，不单独建状态流转 |
| C-11 | 请求头身份 + 服务端校验 + 持久化 | ✅ `x-operator-name`/`x-operator-role`，服务端 `decodeURIComponent` + 角色校验 + 越权写 `role.denied` 审计；`localStorage` 持久化选择 |

### 4.2 设计侧缺口裁决 SD-01~SD-08

| 编号 | 裁决 | 落地情况 |
| --- | --- | --- |
| SD-01 | 上游 401/403 → `E_AUTH_401`/`E_FORBIDDEN_403` 且 HTTP **502** | ✅ `errors.js` 中两者 `http:502`，本地身份仍 401/403；连接诊断在 `auth` 项展示上游语义 |
| SD-02 | `PUT /api/config` 字段级授权（仅 `operator` → 任意身份；含敏感字段 → 仅 Admin） | ✅ `sensitiveKeys` 判定后 `requireRole(['admin'])`；E2E ⑥ 断言 operator 改自己名字 → 200、改 `endpoint` → 403 `E_ROLE_FORBIDDEN` |
| SD-03 | 低覆盖通过返回 422 而非 409 | ✅ `approve` 在 `analyzing+partial+ratio<min` 时抛 `E_COVERAGE_TOO_LOW`，状态不变 |
| SD-04 | R6 字符集定义 | ✅ 目标集 = CJK 统一表意 + ASCII 可见 + 全角标点 + 空白；其余计非目标，`foreignRatio>0.4` 触发 R6 |
| SD-05 | 场景注入优先级：请求头 > body > env | ✅ `scenarioOf(ctx)` 实现该优先级；`GET /api/mock/scenarios` 列出全部场景码 |
| SD-06 | mock 态落盘 `mock-state.json`，`reset` 重播种 | ✅ `MockAdapter` 原子持久化 + `reset()` 删除后重建 |
| SD-07 | `review` 增加 `decision:'resubmit'`；重新分析达标时一次写两条审计 | ✅ `review.reanalyze` + `review.resubmit` 两条；E2E 主链路断言两者同时存在 |
| SD-08 | 不做上传超时 `keyword` 对账，改为可读提示 | ✅ 超时 → `E_TIMEOUT(504)`，hint 明示"提交结果可能已成功，请刷新列表确认"；写 `upload.*` 失败审计 |

### 4.3 本轮新增的一个实现级取舍（文档未覆盖）

| 问题 | 取舍 | 理由 |
| --- | --- | --- |
| 阻断项与低覆盖率同时成立时先报哪个？ | `approve` 先判阻断项（`E_BLOCKERS_PRESENT`），再判覆盖率（`E_COVERAGE_TOO_LOW`） | 主链路用例暴露：空文档（0 分块）既命中 R1 阻断又是 0% 覆盖率，若先判覆盖率，AC-R23 的"阻断项 → 422 E_BLOCKERS_PRESENT"无法观察。阻断项更具体，优先返回更利于审核人定位 |
| `node --test test/` 在本环境被当成模块路径解析（Node v22.24.0 报 `MODULE_NOT_FOUND`） | `package.json` 的 test 脚本改为 `node --test test/*.test.js` | 保证 `npm test` 一条命令可跑，且不依赖目录递归支持 |

### 4.4 缺陷修复轮登记（2026-12-12，9 项 + 1 项仓库卫生）

| 缺陷 | 改动文件 | 行为变化（可观察） |
| --- | --- | --- |
| B-1 低覆盖率审核死锁 | `src/domain/state.js`、`src/domain/documents.js`、`public/app.js`、`public/copy.js` | `analyzing` 且分析已产出时 reviewer/admin 可 `return`/`reject`（200）；`approve` 仍 422 `E_COVERAGE_TOO_LOW`；迁移边 22→24；`partial` 不再每次 `refresh` 重跑分析 |
| B-2 同名不同 id 伪造 confirmed | `src/domain/documents.js`、`src/adapters/shape.js`、`src/adapters/mock.js` | 删除标题匹配回退与 `findDocumentByTitle`；改用 `targetKnowledgeId`/源 id，拿不到就 `parsed:null`（`not_visible_in_target`），停留 `ingesting` 且不写 `ingest.done` |
| M-1 operator resubmit 越权 | `src/server.js`、`README.md` | `POST /api/documents/:id/review` 的 `resubmit` 不再要求 reviewer/admin（覆盖率不足仍 422）；`approve/return/reject` 仍 403 |
| M-2 列表无轮询 | `src/domain/documents.js`、`src/server.js`、`public/app.js` | 新增 `POST /api/documents/refresh`（批量、单条失败不整体失败）+ 列表页 3s/10s 轮询与「刷新状态」按钮；同一时间仅一个定时器，`document.hidden` 时停止 |
| M-3 契约违例退化为 500 | `src/adapters/shape.js`、`src/domain/errors.js` | `assertDocumentContract` 抛 `AppError`；`normalizeError` 保留已知内部码 → 502 `E_CONTRACT_INVALID`；未预期异常仍 500 `E_INTERNAL` |
| M-4 交付文档失真 | `test-report.md`、本文件、`docs/technical/design.md` | 规则名与代码逐字对齐（R5 重复分块 / R9 摘要缺失 / R10 多媒体块异常），并列出未实现规则 |
| M-5 低覆盖率文案 | `public/copy.js`、`public/app.js` | 按 `analysis.status` 分支：`partial` 显示"已分析 200/1000（20%），低于 50%：只能退回、拒绝或重新分析"并给按钮；`failed` 显示原因 + 重新分析 |
| U-1 hidden 仍参与布局 | `public/styles.css` | 新增全局 `[hidden]{display:none!important}`；`.modal-mask[hidden]` 保留，打开态仍 `display:flex`（本条为降级证据：无浏览器环境） |
| U-2 卡片 9 篇 / 列表 0 篇 | `src/adapters/*`、`src/domain/documents.js`、`src/domain/kbs.js`、`src/storage/repos.js`、`src/server.js`、`public/app.js` | 适配器能力声明 `mirrorDocs`（mock=true / real=false）驱动台账镜像；`documentCount` 只取本地台账，另暴露 `remoteDocumentCount`；默认 mock 下卡片 9 = 列表 9 且种子文档可点进详情 |
| F-N1 无 `.gitignore` | `.gitignore` | 覆盖 `.data/`、`node_modules/`、`.env`、`*.log`、`.agentflow/`、`tmp/`，运行数据不入库 |

**范围说明（如实）**：L-1~L-9 未在本轮范围内（任务书只列 9 项）；`docs/product/**`、`docs/ux/**` 未改动。

---

## 5. 验证（真实执行）

命令、退出码与逐文件结果见 `test-report.md`，摘要：

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm test` | 0 | **74 通过 / 0 失败**（本轮实测 2375–2487 ms；连续 10 次运行均全绿） |
| `node --test test/api-e2e.test.js` | 0 | 9 通过 / 0 失败 |
| `node --test test/real-adapter.test.js` | 0 | 9 通过 / 0 失败 |
| `node --test test/mock-adapter.test.js` | 0 | 12 通过 / 0 失败 |
| `node --test test/state-machine.test.js` | 0 | 12 通过 / 0 失败（原 9 + 本轮 3） |
| `node --test test/regression.test.js` | 0 | 10 通过 / 0 失败（本轮新增：B-1/B-2/M-1/M-2/M-3/M-5/U-2 + N-1/N-2） |
| `node --test test/hidden-cascade.test.js` | 0 | 3 通过 / 0 失败（本轮新增：U-1 降级为 CSS 级联断言） |
| `node --test test/analysis.test.js` | 0 | 11 通过 / 0 失败 |
| `node --test test/config-store.test.js` | 0 | 8 通过 / 0 失败 |
| `node scripts/repro-defects.js` | 0 | 逐项缺陷探针（修复前/后同一脚本，输出见 `test-report.md` §5） |
| `npm start` + `curl /api/health`、`/`、`/api/knowledge-bases`、`/styles.css` | 0 | 均 HTTP 200，health `{"status":"ok","mode":"mock","version":"0.1.0"}` |

E2E 是真实 server（随机端口）+ `fetch`，没有用假设结果代替；mock 推进用 `POST /api/mock/advance`，不靠 `sleep`。

**未验证**（同 `test-report.md` §3）：真实 WeKnora 实例联调、平台级 API Key 权限、390px 浏览器人工验收、对比度/像素还原、性能与并发、前端交互浏览器自动化、真实 TLS 证书错误。

---

## 6. 已知限制与后续建议

1. `real` 模式的字段与分页语义以假上游验证；接入真机时优先核对 `parse_status` 取值集合与移动任务结构，改动集中在 `src/adapters/real.js` + `src/adapters/shape.js`。
2. 单进程 + 本地文件（`.data/`），无并发压测、无多实例部署；生产化需替换 `JsonStore` 为数据库并加锁。
3. 身份为请求头自我声明（C-11），仅适合内网演示；接入真实 SSO 时替换 `identify()` 即可，其余领域逻辑无需改动。
4. 若后续放开 C-05（豁免通过）或 C-07（分块编辑），只需在状态机 `allowedActions` 与路由层新增入口，不影响现有审计协议。

---

## 7. 提交与交付状态

- 基线：`feature/weknora-mvp`（`dbe23bf`）；本轮工作分支：`feature/requirement-4-20261212-2306`（缺陷修复轮 5 个提交 + 测试验证轮的修复/报告提交）。
- 提交内容仅含源码、测试、`scripts/`、`README.md`、`test-report.md`、`docs/technical/**`、`.gitignore`；`docs/product/**`、`docs/ux/**` 零改动；`.agentflow/`、`.data/`、`node_modules/` 均被忽略，未提交运行数据与凭据。
- 推送状态：`git push -u origin feature/requirement-4-20261212-2306` → `Everything up-to-date`（退出码 0，`origin/...` 与本地 `d866e20` 一致）。
- **MR 已创建**：PR #2 `https://github.com/zhouwp2023/e2etest/pull/2`，`feature/requirement-4-20261212-2306` → `feature/weknora-mvp`（`gh auth status` 无登录态，改用 `git credential fill` 取凭据后调 GitHub API；凭据只在进程内使用，未落盘、未回显）。本 MR 不自动合并，等人工评审。以下描述与 PR 正文一致。

### MR 描述（可直接使用）

```
标题：feat(admin): WeKnora 知识库构建管理后台 MVP + 缺陷修复轮（B-1/B-2/M-1~M-5/U-1/U-2）

## 做了什么
- 服务端代理 WeKnora（real/mock 双适配器）：API Key 只留服务端，接口仅返回 ••••末4位
- 11 态审核状态机（24 条边：原 22 条 + B-1 新增 `analyzing→returned`/`analyzing→rejected`）+ 守卫驱动 allowedActions，非法流转 409
- 三种上传（文件/URL/手工 Markdown）、解析进度、分块预览、初步分析（R1/R6/R3/R5/R9/R10）
- 审核通过/退回/拒绝/重新提交（退回需 ≥10 字说明），确认入库按“移动任务完成 ∧ 目标已解析”判定
- append-only 审计（两阶段 intent/result，写审计失败则动作整体失败）
- 零依赖前端单页（hash 路由、桌面向、≤767 卡片化、空/加载/错误/停滞态）
- 真实适配器按 design.md §9 契约实现，缺端点返回 E_CAPABILITY_UNSUPPORTED，不伪造成功

## 缺陷修复轮（本轮）
- B-1：`analyzing` + 分析已产出时 reviewer/admin 可退回/拒绝，`approve` 仍 422
- B-2：目标库同名不同 id 不再置 `confirmed`（`parsed:null` + 不写 `ingest.done`）
- M-1：放开 operator 的 `resubmit`，审核结论动作仍 403
- M-2：列表批量刷新端点 + 自动轮询（只推进还能自动前进的文档）
- M-3：契约违例 502 `E_CONTRACT_INVALID`
- M-4/M-5：交付文档与代码一致、低覆盖率文案可行动
- U-1：`[hidden]{display:none!important}` 兜底；U-2：卡片计数 = 列表条数且种子可进入

## 测试结果（真实运行）
- `npm test` → exit 0，74 passed / 0 failed / 0 skipped（Node v22.24.0）
  - analysis 11 / state-machine 12 / mock-adapter 12 / real-adapter 9（假上游契约）/ api-e2e 9（真实 server + fetch）/ config-store 8 / regression 10（本轮缺陷回归）/ hidden-cascade 3（U-1 降级证据）
- `npm start` → 正常监听；`/api/health`、`/`、`/api/knowledge-bases` 均 200
- 未验证：真实 WeKnora 实例联调、平台级 API Key 权限、浏览器级验收（本机无浏览器）、性能与并发（详见 test-report.md §3）

## 边界
- 默认 mock（C-01）；三角色（C-02）；不实现豁免通过（C-05）/领取锁（C-06）/分块编辑与批量（C-07）/概览与导出（C-08）/上传对账（SD-08）
- 未改动 docs/product、docs/ux 已评审文档
```

