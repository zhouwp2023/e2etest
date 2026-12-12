# 独立评审报告 — WeKnora 知识库构建管理后台 MVP

**评审结论：REJECT（不通过）**

- 仓库/分支：`/workspace/WeKnora-Admin`，`feature/requirement-3-20261212-2142`
- 被评审提交：`9b47466`（实现）、`93e41bf`（README 修正），工作区干净（`git status --short` 无输出）
- 评审角色：独立评审（后端服务、数据与 API），只读审查 + 独立复跑，未修改任何被评审文件
- 阻断缺陷：2 条（B-1、B-2），均为可稳定复现的行为缺陷，且与 `docs/product/decisions.md`（优先级最高）的裁决冲突
- 中等缺陷：5 条（M-1~M-5）；低缺陷：9 条（L-1~L-9）

> 说明：自动化测试**确实真实运行且通过**（58/58，退出码 0），代码质量整体不低；REJECT 的依据不是"测试造假设"，而是两处业务闭环与"不得伪造成功"的硬约束被破坏（详见 B-1、B-2）。评审未采用任何以假设结果替代执行的证据。

---

## 1. 评审依据与范围

按任务书顺序阅读（未改动其中任何文件）：

| 文件 | 用途 |
| --- | --- |
| `docs/product/decisions.md` | 人工裁决（最高优先级）：D1 隔离库→正式库、D2 阈值与"低于 50% 只能退回/拒绝/重新分析"、D4 已入库判据 |
| `docs/product/requirement.md` | PRD：§6.3 规则集、§8.3 状态机、§11 真实 API 契约、§14 AC（重点 AC-12/26/30/41/44/48） |
| `docs/product/design.md` | §9 适配层契约、§9.5 能力缺失降级、§10 分析引擎 |
| `docs/ux/flows.md`、`docs/ux/design-spec.md`、`docs/ux/prototype/index.html` | 交互与视觉基准（本轮仅做代码级核对，未做像素比对） |
| 实现：`src/**`、`public/**`、`test/**`、`README.md`、`test-report.md` | 被评审对象 |

任务书声明的 P0 范围（连接/建库/三种上传/解析轮询/分块与初步分析/审核状态机/确认入库/审计/角色校验/中文 UI/真实与 mock 适配器/`npm test`+`npm start`）逐项核对，见 §4。

---

## 2. 我实际执行的验证（真实运行，非引用上游结论）

| # | 命令 / 探针 | 结果 |
| --- | --- | --- |
| 1 | `node --version` | `v22.24.0`（满足 `engines.node >= 20`） |
| 2 | `npm test`（复跑两次） | **退出码 0**，`# tests 58 / # pass 58 / # fail 0 / # skipped 0`（约 2.4s） |
| 3 | `for f in $(find src public -name '*.js'); node --check $f` | 全部通过，无语法错误 |
| 4 | `PORT=3199 WEKNORA_DATA_DIR=/tmp/wk-start npm start` + curl | `/api/health`=200、`/`=200、`/styles.css`=200；`/api/knowledge-bases` 返回 mock 种子 4 库；启动日志 `mode=mock` |
| 5 | 探针 A：`huge_chunks` 文档走到 `analyzing` 后调用 `POST /review` `return` / `reject` | **两项均返回 409 `E_INVALID_TRANSITION`**（见 B-1） |
| 6 | 探针 B：`returned` 状态下以 operator 读取 `allowedActions` 并调用 `resubmit` | `allowedActions` 含 `resubmit(enabled:true)`，但接口返回 **403 `E_ROLE_FORBIDDEN`**（见 M-1） |
| 7 | 探针 C：`MOCK_STAGE_MS=100` 上传后 600ms 查库内文档列表 / 详情 | 列表仍为 `state=parsing, parseStatus=pending`（远端已 `completed`）；仅 `POST /refresh` 后才变 `awaiting_review`（见 M-2） |
| 8 | 探针 D：真实模式 + 假上游返回 `{success:true,data:{file_name...}}`（缺 `id`）上传 | HTTP **500 `E_INTERNAL`**「服务内部错误」，而非文档承诺的 502 `E_CONTRACT_INVALID`（见 M-3） |
| 9 | 探针 E：真实模式，移动后源文档 404、目标库存在**同名但不同 id** 的 `completed` 文档 | `checkTargetParsed` 返回 `{parsed:true, reason:'matched_by_keyword'}` → 会被置 `confirmed`（见 B-2） |
| 10 | 探针 F：admin 提交入库、operator 轮询进度 | `ingest.done` 审计 `actor=王运营/role=operator`（实际提交人是 admin，见 L-1） |
| 11 | 探针 G：`PUT /api/knowledge-bases/kb_demo1 {description:'新描述XYZ'}` | 200 但列表/详情 description 仍为原值（见 L-4） |
| 12 | `git status` / `git show --stat` / `git ls-tree` | 工作区干净；`docs/product`、`docs/ux` 零改动；未提交 `node_modules`/`.data`/`.env`/`.agentflow` |

---

## 3. 缺陷清单（按严重程度）

### 3.1 阻断（Blocker）

#### B-1 覆盖率 < 50% 的文档在审核层"死锁"：既不能通过（符合设计），也不能退回/拒绝（违反裁决 D2）

- **位置**
  - `src/domain/state.js:62-64`（`analyzing` 只有 `analysis:done` 且覆盖率 ≥ `approveCoverageMin` 才能迁出，无 partial 出口）
  - `src/domain/documents.js:481-528`（`runAnalysis`：覆盖率不足时只把 `analysis.status` 置 `partial`，`doc.state` 保持 `analyzing`）
  - `src/domain/documents.js:651-655`（`review()`：`return` 只允许 `awaiting_review`，`reject` 只允许 `awaiting_review|returned`）
  - `public/app.js:935-955`（`reviewHtml`：`analyzing` 状态无任何审核按钮，只提示"解析与分析完成后进入审核"）
- **复现**（探针 A，真实 server）：
  ```
  上传时带 x-mock-scenario: huge_chunks → 推进解析 → POST /refresh
  state=analyzing, analysis.status=partial, coverage={fetched:200,total:1000,ratio:0.2}
  allowedActions=[refresh, reanalyze]
  POST /review {decision:'return'} → 409 E_INVALID_TRANSITION "当前状态“分析中”不允许执行该操作"
  POST /review {decision:'reject'} → 409 E_INVALID_TRANSITION
  ```
- **影响**
  - `decisions.md` D2 明确："`approveCoverageMin = 50`（低于 50% 禁止通过，**只能退回/拒绝/重新分析**）"；`requirement.md` §8.3 也规定 `analysis_partial → pending_review（带标注）`、"不得直接 approved"。实现只留下"重新分析"，而重新分析的拉到上限仍是 200/1000（覆盖率不会变），因此对任何总分块 > 400 的大文档（`fetchCapChunks=200`，50% 门槛）**审核流程永久无法收敛**：既无法入库（正确），也无法拒绝（错误），该文档会永远停在"分析中"并持续出现在列表里。
  - 这是审核闭环（本节点 P0 的"审核状态机"与"确认入库"前置）无法完成的情形，不是外观问题。
- **修复建议**
  1. 在 `TRANSITIONS` 增加 `analyzing --analysis:partial--> awaiting_review`（守卫：`coverage<approveCoverageMin` 且 `analysis` 存在），或在状态集中显式引入 `analysis_partial`（requirement §8.3）并允许 `→ awaiting_review` 与 `→ rejected`；
  2. `allowedActions`：该状态下 `approve.enabled=false`（reason `E_COVERAGE_TOO_LOW`）、`return`/`reject`/`reanalyze` 可用；
  3. `reviewHtml` 的空态文案改为"覆盖率不足，只能退回/拒绝/重新分析"；
  4. 补 E2E 与状态机用例：`huge_chunks` 文档 `return` → 200、`reject` → 200，且 `approve` 仍为 422。

#### B-2 真实模式"已入库"判定可用"同名文档"伪造：目标库任意同名 `completed` 文档都会被当作移动结果

- **位置**：`src/domain/documents.js:831-852`（`checkTargetParsed` 的 404 回退分支）
  ```js
  } catch (e) {
    if (e.code === 'E_NOT_FOUND_404' && targetKbId) {
      const { items } = await this.adapter.listDocuments(targetKbId, { keyword: doc.title, pageSize: 100 });
      const hit = items.find((i) => i.title === doc.title || i.fileName === doc.title);
      if (!hit) return { parsed: null, ... };
      return { parsed: hit.parseStatus === 'completed', ..., reason: 'matched_by_keyword' };
    }
  ```
- **复现**（探针 E，真实适配器 + 假上游）：移动后 `GET /api/v1/knowledge/kn_src` 返回 404，目标库 `GET /knowledge-bases/kb_prod/knowledge` 返回 `[{id:'kn_other', file_name:'同名文档.txt', parse_status:'completed'}]` → `checkTargetParsed` 返回 `{"parsed":true,"reason":"matched_by_keyword"}`，`pollIngest` 随即把文档置 `confirmed` 并写 `ingest.done`「已移入正式库」。
- **影响**
  - 直接违反 D1"**不允许用本地状态伪造已入库**"与 D4"目标库**该文档** `parse_status=completed`"：判定用的不是被移动的文档，而是"标题相同"的另一篇（可能是目标库里早就存在的同名文件）。
  - 该分支在真实模式下大概率是**常态路径**：`design.md` §7.4 明确移动后"隔离库不再保留副本"，源 `knowledge_id` 极可能 404，于是入库确认几乎都会走这条不可靠匹配，产物是"已入库"状态 + `ingest.done` 审计（合规留痕被污染）。
  - 代码里本来就有正确的"无法确认"语义（`parsed:null` + "无法确认目标库文档解析状态"），却选择了"标题命中即确认"。
- **修复建议**
  1. `checkTargetParsed` 只接受**同一文档**的证据：优先用移动任务返回的 `target_knowledge_id`/映射（如无则用 `GET /knowledge/{id}` 且校验 `knowledge_base_id === targetKbId`）；不得以标题匹配作为 `parsed:true` 的依据；
  2. 无法确认时保持 `ingesting` + `parsed:null` + 可读文案（已有分支），并允许 Admin 手动"重新轮询/放弃"；绝不置 `confirmed`；
  3. mock 侧补一个"目标库存在同名文档"的用例，E2E 断言此为 `parsed=null`（不是 `true`）。

### 3.2 中等（Medium）

#### M-1 `allowedActions` 与路由角色校验不一致：operator 看到"重新提交审核"按钮，点击必 403

- **位置**：`src/domain/state.js:195-198`（`returned` 状态对**任意角色**都 push `resubmit`）、`src/server.js:515-520`（`POST /documents/:id/review` 一律 `requireRole(['reviewer','admin'])`）、`public/app.js:986`（直接渲染该按钮）
- **复现**（探针 B）：operator 在 `returned` 文档上 `allowedActions` = `[reanalyze, resubmit]` 均 `enabled`；点 `resubmit` → `403 E_ROLE_FORBIDDEN`（`required:"reviewer|admin"`）。
- **影响**：违反实现自己宣称的不变式"`allowedActions` 是按钮可用性唯一来源，UI 与服务端共用一份规则"（`implementation.md` §2.2）；同时与 `README` 角色表（operator 无"重新提交"权限）自相矛盾，演示时必然出现"按钮可点却报无权"。operator 实际还能通过 `reanalyze` 间接触发重提（`documents.js:504-515`），策略本身也自相矛盾。
- **修复建议**：二选一并写进 README/`implementation.md`——(a) `allowedActions` 的 `resubmit` 仅对 `REVIEW_ROLES` 输出；(b) 放开路由允许 operator 对自己上传的文档 `resubmit`（与 D5"退回后可重新提交"一致）。并补 `state-machine.test.js` 的 `returned + operator` 断言。

#### M-2 文档列表没有轮询/刷新入口，列表状态长期陈旧，与 AC-12"无需手动刷新"不符

- **位置**：`public/app.js:513-574`（`viewKb` 只做一次 GET）、`public/app.js:1102-1130`（`maybePoll` 仅对 `route.name === 'doc'` 生效）
- **复现**（探针 C）：`MOCK_STAGE_MS=100` 上传后等 600ms（mock 侧已 `completed`），`GET /api/knowledge-bases/:id/documents` 仍返回 `state=parsing, parseStatus=pending`；只有调用 `POST /api/documents/:id/refresh` 才变 `awaiting_review`。
- **影响**：上传后列表不会"随后自动进入解析中/待审核"，用户若不进详情页就永远看到"已提交待解析/解析中"；`requirement.md` AC-12、AC-24 的可观察结论在列表页不成立。本节点 P0 写的是"文档列表/详情：解析状态轮询"，列表侧缺失。
- **修复建议**：列表页按 3s/10s 节流轮询（服务端提供批量 refresh 或列表接口顺带刷新在途文档），或至少提供"刷新状态"按钮；并补一条断言列表状态会自更新的用例。

#### M-3 契约违例被归一成 500 `E_INTERNAL`，与文档承诺的 502 `E_CONTRACT_INVALID` 不一致

- **位置**：`src/adapters/shape.js:114-122`（`assertDocumentContract` 抛**普通 Error**，仅带 `code` 属性）、`src/domain/errors.js:165-169`（`normalizeError` 只认 `name==='AppError'`，丢弃 `e.code`）
- **复现**（探针 D）：真实模式上游上传返回 `{success:true,data:{file_name:...}}`（缺 `id`）→ `500 {"code":"E_INTERNAL","message":"服务内部错误","detail":{"reason":"远端文档缺少 id"}}`。
- **影响**：`README`/`implementation.md`/`test-report.md` 均声称"缺字段 → `E_CONTRACT_INVALID(502)`；错误可读"。实际用户看到"服务内部错误，请重试"，与"遵循 Swagger 契约、缺字段不伪造"的可观测承诺不符；也导致排障时无法区分上游版本漂移与自身 Bug。同类问题也存在于 `refresh()` 中 `adapter.getDocument` 的契约失败路径。
- **修复建议**：`assertDocumentContract` 改为抛 `new AppError('E_CONTRACT_INVALID', ...)`；`normalizeError` 对带 `code` 且命中 `CODES` 的 Error 保留原码（保持未预期异常不泄露细节）。补一条真实模式 HTTP 层断言。

#### M-4 `test-report.md` §2.3 对分析规则测试的描述与实际不符（交付证据描述失真）

- **位置**：`test-report.md:45`、`test-report.md:48`
- **事实**：报告写"R5（空标题/极短）、R9（语言混杂）、R10（重复行）"；而 `src/domain/analysis.js:17-24` 与 `test/analysis.test.js:91-110` 的实际规则是 **R5 重复分块、R9 摘要缺失、R10 多媒体块异常（`image_ocr` 空内容）**。同理 `implementation.md` §2.3 的规则列表是正确的，两份交付物自相矛盾。
- **影响**：测试确实运行并通过，但报告描述的"测了什么"不可作为该结论的证据；评审/验收若据此判断"空标题、语言混杂、重复行已被覆盖"会误判（这三项实际未实现，见 L-5）。属于证据质量问题，不涉及伪造通过。
- **修复建议**：按实际规则重写 `test-report.md` §2.3；同时按 L-5 的结论明确列出"未实现的规则"。

#### M-5 B-1 的界面表征：低覆盖率审核页文案误导 + 无可用动作

- **位置**：`public/app.js:941-954`（`canReview=false` 时统一提示"解析与分析完成后进入审核"）
- **影响**：解析与分析**都已完成**（`analysis.status=partial`），页面却提示"完成后进入审核"，审核员既无结论按钮也看不出该找谁处理；与 `requirement.md` §9.3 降级策略（"给出新的风险结论/允许通过"受限时应给出可行动作）相悖。
- **修复建议**：随 B-1 一并修；该分支需按 `analysis.status` 区分文案（`failed` / `partial` / 未开始），并给出"退回/拒绝/重新分析/联系上传者"中的可行动作。

### 3.3 低（Low）

| 编号 | 问题 | 位置 | 影响与建议 |
| --- | --- | --- | --- |
| L-1 | 入库完成/解析完成审计归属"轮询者"而非实际操作人 | `documents.js:854-916`（`pollIngest` 用调用者身份写 `ingest.done`）、`documents.js:931-934`（`GET /ingest` 触发推进） | 探针 F：admin 提交、operator 轮询 → `ingest.done` 记录 `王运营/operator`。`requirement.md` §13 要求审计含真实操作人；建议轮询驱动的状态迁移记为 `actor=系统/role=system`，或把提交人存到 `doc.ingest.by` 并写入审计。同理 `parse.completed` 由刷新者归属。 |
| L-2 | README 与文案宣称页面有"推进解析"按钮，实际不存在 | `README.md:124`、`public/copy.js:82`（`hints.mockOnly`） | `public/app.js` 无任何 `POST /api/mock/advance` 调用与对应按钮（`grep` 仅有文案）。演示/验收时按文档找不到该能力；建议实现按钮（含角色/模式守卫）或删除该描述。 |
| L-3 | README 接口/权限表与实际端点不符 | `README.md:37`（`documents.jsonl`→实际 `documents.json`）、`README.md:68`（`GET /api/v1/knowledge/:id/chunks`→实际 `GET /api/v1/chunks/{knowledge_id}`；`GET /api/v1/knowledge/move/:taskId`→实际 `GET /api/v1/knowledge/move/progress/{task_id}`）、`README.md:88`（把 `stalled`/`cancelled` 列为状态，实际分别是派生标记与并入 `parse_failed`） | 直接影响真实实例接入时"该给 Key 开哪个权限/调哪个端点"的判断；建议按 `src/adapters/real.js` 的实际路径改写。 |
| L-4 | `PUT /api/knowledge-bases/:id` 接受 `description` 但永不生效 | `kbs.js:135-166`（写入 overlay）、`kbs.js:71-97`（`list()` 用远端 description，overlay 只参与 `productionKbId`） | 探针 G：接口 200、返回值与列表仍是旧描述（静默无效）。README:98 宣称可"改名、改描述"。建议要么真正生效（overlay 覆盖展示字段），要么拒绝该字段并文档说明。 |
| L-5 | 初步分析只实现 6/12 条规则且未在取舍章节声明 | `src/domain/analysis.js`（仅 R1/R6/R3/R5/R9/R10）；`implementation.md` §2.3 只列实现顺序，§4.3 未登记该裁剪 | 缺 R2/R4/R7/R8/R11/R12（多为 warning/info）。按 D5"优先可运行闭环"本可接受，但必须在 `implementation.md` 明确写"未实现规则 + 理由"，否则与 `requirement.md` §6.3 的对照无从判断。 |
| L-6 | `approve` 校验顺序：状态非法时先报阻断项 | `documents.js:611-627` | 例如 `returned` 且仍有阻断项时，`approve` 返回 422 `E_BLOCKERS_PRESENT` 而不是 409 `E_INVALID_TRANSITION`，与"非法跳转一律 409"的承诺不一致。建议先判状态再判阻断项。 |
| L-7 | 恒真断言（无验证价值） | `test/real-adapter.test.js:278` | `assert.deepStrictEqual(Object.keys(mock.kbShape || {}), Object.keys(mock.kbShape || {}))` 永远通过；本意应是 KB 字段集一致性断言（`KB_FIELDS`）。建议删除或改为真实断言，避免"看起来覆盖了 AC-R48"的错觉。 |
| L-8 | 未知/缺失 `parse_status` 被静默映射为 `pending` | `src/adapters/shape.js:41-43`（`normalizeParseStatus` 回退 `pending`） | 与 `design.md` §9.4"状态未知 + 触发重试"、§8.1 错误归一相悖：上游字段漂移会表现为"一直排队中"，而不是可读的契约错误。建议对未知值保留 `unknown` 并在 UI 标注。 |
| L-9 | `html, body { overflow-x: hidden }` 会掩盖横向溢出而非消除它 | `public/styles.css:35` | 与"390 窄屏不横向溢出"的验收意图相冲突（内容可能被裁切而不是换行）。建议改为局部 `min-width:0`/`overflow-wrap`，并保留真实溢出可见以便验收。 |

---

## 4. 已核实通过的部分（用于界定修复范围）

以下几项经代码阅读 + 实际运行/复跑确认，**不是**缺陷，修复时不应回退：

1. **测试真实运行**：`npm test` 退出码 0，58/58 全通过（我复跑两次，结果一致）；E2E 使用真实 server + 随机端口 + `fetch`，mock 推进用 `POST /api/mock/advance`，不依赖 `sleep`。
2. **凭据边界**：`ConfigRepo.view()` 只输出 `••••末4位`；E2E 断言响应/HTML/`app.js` 不含明文 Key；`app.js` 只把用户新输入的 Key 提交给本机服务端；日志只记 method/path/status；审计 `sanitize()` 剔除敏感键名。
3. **审计**：`audit.jsonl` 追加写、两阶段 intent/result；无修改/删除路由（E2E 断言 404/405 且记录数不变）；审计写失败时动作整体失败且不落本地记录（E2E 断言文档数 0）；上传审计 `targetId` 已正确回填。
4. **状态机**：11 态标签齐全、22 条合法边逐条可解析、终态拒绝所有事件、覆盖率守卫存在；`cancelled → parse_failed`（C-10）落地。
5. **角色校验**：建库/改目标/配置敏感字段/测试连接/重置 mock 需 Admin；审核需 Reviewer/Admin；入库需 Admin；越权写 `role.denied` 审计；`PUT /api/config` 字段级授权（SD-02）按预期区分 200/403。
6. **真实适配器**：`X-API-Key` 与 `Bearer` 双认证；`/api/v1` 前缀去重；401/403/404/409/429/5xx/超时/拒连分类正确（假上游逐项验证）；能力端点 404 归一 `E_CAPABILITY_UNSUPPORTED` 且不返回空数组冒充成功；GET 重试 2 次、POST 不重试；multipart 上传字段与文件名正确；`move` 体含 `source_kb_id/target_kb_id/knowledge_ids/mode`。
7. **mock 与 real 同构**：两者返回均经 `shape.js` 归一，字段集一致断言存在（`test/real-adapter.test.js:260-277`），业务层无 `if (mock)` 分支。
8. **入库判据形状正确**：`submitIngest` 校验 admin + 源文档 `parse_status=completed` + `checkTarget`（productionKbId 存在、非自身、同类型、在 `move-targets` 中）；无合法目标时 422 且 `allowedActions.ingest.enabled=false` 并给出原因（E2E 覆盖）；移动失败可重试且保留审核结论；任务完成但目标在解析时保持 `ingesting`（E2E 覆盖）。
9. **敏感/破坏性操作**：重新解析、拒绝、入库均有二次确认弹窗，且 `reparse` 文案提示"会删除现有内容、结论失效"。
10. **仓库卫生**：未改动 `docs/product`、`docs/ux`；未提交 `node_modules`、`.data`、`.env`、`.agentflow`；`.gitignore` 覆盖运行数据；`git status` 干净。
11. **可运行性**：`npm start` 一条命令启动，`/api/health`、`/`、静态资源、API 均 200。

---

## 5. 本轮未验证（如实标注，不作为通过依据）

以下项我**没有**验证，评审结论不依赖它们，也不应被理解为已验证：

1. 真实 WeKnora 实例联调（环境无实例）：`real` 模式仅契约级验证，`parse_status` 取值集合、`move` 任务结构与"移动后 `knowledge_id` 是否变化"均未知——这正是 B-2 风险被放大的前提，需真机确认。
2. 平台级 API Key 的权限范围（`manage_kbs`/`ingest`/`retrieve`）未核对。
3. 浏览器视觉与响应式：**未运行任何浏览器**，390/768px 无横向溢出、对比度 4.5:1、键盘可达、像素还原均未验证（M-2/L-9 是代码级推断）。
4. 前端交互自动化（弹窗、轮询、身份切换）无浏览器级用例。
5. 性能与并发（500 文档列表、200 块渲染、12 万行审计查询）、多实例部署、大文件上传吞吐。
6. 真实 TLS 证书错误与反向代理子路径场景（仅实现，未构造验证）。
7. 审计保留期/数据保留期（配置项 `retention` 只有默认值，未见清理实现；`requirement.md` Q8 保留期待确认，本轮不作为缺陷计入）。

---

## 6. 放行条件（Re-review 的最小集）

必须修复并给出可复现证据：

1. **B-1**：`analyzing + 覆盖率<50%` 的文档可被退回/拒绝（`return`/`reject` 返回 200，`approve` 仍 422），并补 E2E + 状态机用例；`reviewHtml` 文案与动作同步修正。
2. **B-2**：`checkTargetParsed` 不再以标题匹配置 `parsed:true`；无同文档证据时保持 `ingesting` + `parsed:null`，补 mock/真实适配器用例。
3. **M-1**：`allowedActions` 与路由角色校验一致（二者择一修正），README 角色表与实现一致。
4. **M-2**：列表页状态能自动更新（轮询或刷新入口），AC-12 可观察。
5. **M-3**：契约违例返回 502 `E_CONTRACT_INVALID`（含真实模式 HTTP 层断言）。
6. **M-4**：`test-report.md` 与实际测试内容一致，并显式列出未实现的规则。
7. L-1~L-9 建议同批处理；至少 L-2、L-3（文档失真）与 L-7（恒真断言）应一并修正，避免再次以不准确的材料支撑结论。

修复后请重新给出 `npm test` 的真实命令、退出码与结果，以及针对 B-1/B-2 的具体复现步骤与前后对比。

---

## 7. 关于范围取舍的说明（本轮不作为缺陷）

以下偏差与任务书"不为覆盖全部 60 条 AC 扩大范围"一致，我认可为 MVP 取舍，但建议在 `implementation.md` 登记：

- 未实现审核工作台队列页（`requirement.md` §5.3），审核入口在文档详情"审核"tab —— 与本节点 P0 描述一致。
- 未实现分块编辑/启停/批量/取消/删除（C-07）、未实现豁免通过（C-05）、未实现领取锁与四眼（C-06）、未实现概览页/CSV 导出（C-08）——均有裁决依据。
- 身份为请求头自我声明（C-11），`copy.js` 已明确提示"不构成合规审计"，本轮不计为缺陷。
- 分析规则 6/12（见 L-5）：可接受，但需登记而非沉默。
