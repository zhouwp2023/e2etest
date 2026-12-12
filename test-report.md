# 测试报告 — WeKnora 知识库构建管理后台（MVP + 缺陷修复轮）

- 运行时间：2026-12-12（缺陷修复轮，本文件已按本轮真实运行结果更新）
- 运行环境：Linux，Node.js v22.24.0（`engines: node >= 20`）
- 被测代码：`/workspace/WeKnora-Admin`，分支 `feature/requirement-4-20261212-2306`（基线 `feature/weknora-mvp` = `dbe23bf`）
- 运行人：开发实现（自动化执行，无人工干预）
- 本轮范围：B-1、B-2、M-1、M-2、M-3、M-4、M-5、U-1、U-2 + 仓库卫生（`.gitignore`）；L-1~L-9 不在范围内

## 1. 执行命令与退出码（本轮真实输出）

| # | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `npm test`（= `node --test test/*.test.js`） | 0 | **72 通过 / 0 失败 / 0 跳过**，耗时 2396–2527 ms（连续 5 次运行均全绿） |
| 2 | `node --test test/config-store.test.js` | 0 | 8 通过 / 0 失败 |
| 3 | `node --test test/state-machine.test.js` | 0 | 12 通过 / 0 失败 |
| 4 | `node --test test/analysis.test.js` | 0 | 11 通过 / 0 失败 |
| 5 | `node --test test/mock-adapter.test.js` | 0 | 12 通过 / 0 失败 |
| 6 | `node --test test/real-adapter.test.js` | 0 | 9 通过 / 0 失败 |
| 7 | `node --test test/api-e2e.test.js` | 0 | 9 通过 / 0 失败 |
| 8 | `node --test test/regression.test.js` | 0 | 8 通过 / 0 失败（本轮新增缺陷回归） |
| 9 | `node --test test/hidden-cascade.test.js` | 0 | 3 通过 / 0 失败（本轮新增，U-1 降级证据） |
| 10 | `node scripts/repro-defects.js` | 0 | 缺陷探针，修复前/后各跑一次（输出见 §5） |
| 11 | `npm start`（`PORT=3411 WEKNORA_DATA_DIR=/tmp/wk-start MOCK_STAGE_MS=80 node src/server.js`） | 0（手动停止） | 启动日志：`WeKnora 知识库构建管理后台已启动：http://127.0.0.1:3411  mode=mock` |
| 12 | `curl /api/health`、`/`、`/styles.css`、`/copy.js`、`/api/knowledge-bases`（对 #11 实例） | 0 | 均 HTTP 200；health `{"status":"ok","mode":"mock","version":"0.1.0","configured":true}` |

> 自动化测试不使用 `sleep` 等待：mock 由 `POST /api/mock/advance`（或 `MOCK_STAGE_MS`）确定性地推进解析与入库任务；失败/停滞场景通过 `x-mock-scenario` 头或 `scenario` 字段注入。


## 2. 用例覆盖明细

### 2.1 存储与配置（8）
- `config.json` 原子写：临时文件 → `fsync` → `rename`，文件 `0600`、目录 `0700`
- 并发写序列化（同一 key 多次写不产生半截 JSON）
- JSONL 追加与读回（`audit.jsonl` 追加不覆盖）
- 配置读接口只返回掩码（`••••` + 末 4 位），不含明文
- 环境变量优先于文件（含 `WEKNORA_MODE` 默认 `mock`）
- 数据目录隔离（不同 `WEKNORA_DATA_DIR` 互不影响）
- 地址归一化（缺协议 / 含空格被拒；`/api/v1` 后缀被剥离）
- `schemaVersion` 不兼容时报错

### 2.2 状态机（12）
- 11 个状态标签齐全
- 24 条合法流转边逐条驱动（原 22 条 + B-1 新增的 `analyzing→returned`、`analyzing→rejected`）
- 非法流转（如 `confirmed → approved`、`parsing → approved`、`analyzing → approve`）全部被拒
- 覆盖率守卫：`analyzing + partial` 且覆盖率 < 50% 时不可通过
- `allowedActions` 在角色/覆盖率/目标库错误三种上下文下的差异
- **B-1**：`analyzing` + 分析已产出 → reviewer 可退回/可拒绝、`approve` 禁用且 `reasonCode=E_COVERAGE_TOO_LOW`
- **B-1**：分析未产出时 `analyzing` 仍不接受人工结论
- **M-1**：`returned` + operator 的 `allowedActions` 含 `resubmit`
- 退回/拒绝缺少说明（< 10 字）被拒

### 2.3 分析引擎（11）
- R1（解析结果为空）、R6（乱码/不可读）、R3（超长分块）、**R5（重复分块）**、**R9（摘要缺失）**、**R10（多媒体块异常，`image_ocr` 空内容）** 规则命中
  （修正说明：本文件此前把 R5/R9/R10 写成"空标题/语言混杂/重复行"，与 `src/domain/analysis.js` 的 `RULE_TITLES` 不符，本轮按代码逐字更正）
- 覆盖率：200/300 = 66.67% → 风险封顶 `medium`；200/1000 = 20% → `partial` 且不可通过
- 同一输入两次分析结果完全一致（含 `analyzerVersion`）
- 规则触发顺序稳定（R1→R6→R3→R5→R9→R10）
- 文本归一化（全角/空白/换行）
- **未实现规则（如实列出）**：R2 / R4 / R7 / R8 / R11 / R12（PRD §6.3 编号）。取舍理由（D5 精神）：本轮以"可运行闭环 + 可解释准入阻断"为目标，优先落地能直接支撑准入判定的 6 条规则；其余规则未实现，也不在用例中声称覆盖。


### 2.4 Mock 适配器（12）
- 种子数据覆盖（4 个库、9 篇文档，含失败/停滞/空/乱码/超上限/巨量/超长分块）
- 与真实适配器字段集完全对齐（AC-R48 同构断言）
- 推进到终态（解析 → 分析 → 审核 → 入库）
- 重复上传 → 409
- 场景可复现（同一 `scenario` 两次结果一致）
- 超上限分块计数（300 / 1000）
- 分块拉取失败路径
- 移动成功 / 移动失败 / 目标仍在解析中
- `move-targets` 过滤（仅同类型库）
- `probe()` 场景（`auth_401` / `forbidden_403` / `rate_429`）
- `reset()` 恢复种子

### 2.5 真实适配器契约（9，假 HTTP 上游，无真实实例）
- 全部契约路由被命中（方法 + 路径 + 查询参数）
- 三种上传 body（multipart 文件 / URL / 手工 Markdown）
- 鉴权头：`X-API-Key` 与 `Authorization: Bearer` 两种模式
- 错误映射：401→`E_AUTH_401`、403→`E_FORBIDDEN_403`、404→`E_NOT_FOUND_404`、409→业务冲突、429→`E_RATE_LIMIT_429`、5xx→`E_UPSTREAM_5XX`、超时→`E_TIMEOUT`、连接拒绝→`E_NETWORK`
- 能力缺失（非能力探测端点的 404 之外，移动/更新类 404）→ `E_CAPABILITY_UNSUPPORTED`
- 契约违例（缺字段/类型错）→ `E_CONTRACT_INVALID`
- GET 幂等重试 2 次（POST 不重试）
- 两个适配器字段集一致性

### 2.6 API 端到端（9，真实 server + 随机端口 + `fetch`）
① 主链路：建库（含 `productionKbId`）→ 上传文件（multipart）→ 推进解析 → `refresh` → 自动分析 → `awaiting_review` → 非法流转 409 → 退回（说明 < 10 字被拒 / ≥ 10 字成功）→ 重审（`review.reanalyze` + `review.resubmit` 审计）→ 通过（reviewer）→ reviewer 入库 403 → admin 入库 → 推进移动任务 → `confirmed`（要求移动任务完成 **且** 目标文档 `parse_status=completed`）；审计 ≥ 8 条且字段齐全（`actor/role/action/at/note/source/result`）
② 审计 append-only：`PUT/DELETE/PATCH /api/audit` 返回 404/405，记录数不变
③ 重复上传 409（不产生第二条本地记录）、`MAX_UPLOAD_BYTES=1024` 超限 413 且错误含具体上限、real 模式无 endpoint/key → 503 `E_NOT_CONFIGURED`（不是“上传失败”）
④ 阻断项与低覆盖率禁止通过：空文档 R1 → 422 `E_BLOCKERS_PRESENT`；乱码 R6 → 422；覆盖率 66.67% 风险封顶 `medium` 可审核；覆盖率 20% 停留 `analyzing`，强行通过 → 422 `E_COVERAGE_TOO_LOW`；分块拉取失败仍保持 `analyzing`（不落假结论）
⑤ 无合法入库目标 422 `E_NO_INGEST_TARGET`、移动失败可重试后成功、目标仍在解析中保持 `ingesting` 不置 `confirmed`
⑥ 地址语法失败不发任何上游请求（假上游记录 0 次请求，AC-R04）；配置读接口只回掩码且响应/HTML/JS 均不含明文 Key（AC-R05）；字段级授权：operator 改自己名字 200、改 `endpoint` 403 `E_ROLE_FORBIDDEN`（SD-02）；上游 401 诊断输出 `E_AUTH_401` 与「检查 API Key」建议
⑦ 审计写不可用时动作整体拒绝（500 `E_AUDIT_UNAVAILABLE`），且失败前后本地文档总数不变（U-2 播种后台账已有 9 篇，断言改为"前后差值 0"，见 §5.3）
⑧ URL 导入 / 手工 Markdown / 草稿提示 / 空内容 400
⑨ 停滞文档标记「疑似停滞」并可重试解析，写 `retry.parse` 审计

## 3. 未验证范围与限制（真实、不含推测）

1. **未对真实 WeKnora 实例联调**：本环境无实例（`decisions.md` D6），`real` 模式只通过假 HTTP 上游验证契约与错误分类；真实实例的分页字段、`parse_status` 取值、移动任务返回结构若有差异，需以实际 Swagger 为准（适配器集中在 `src/adapters/real.js` + `shape.js`，改动点单一）。
2. **平台级 API Key 权限未验证**：`manage_kbs` / `ingest` / `retrieve` 等权限项来自 `docs/product/design.md` §9，未在真实租户上核对。
3. **无浏览器，U-1/M-5/M-2 的浏览器级行为未验证**：本机实测无 `chromium`/`chromium-browser`/`google-chrome`/`firefox`，也无 `playwright`/`puppeteer`，且仓库零第三方依赖（无 `node_modules`）无法安装。因此：
   - U-1 降级为「按 CSS 级联规则求 `hidden` 元素的 `display` 计算值」（`test/hidden-cascade.test.js` + `scripts/css-cascade.js`），**不等于** `getComputedStyle` 实测，也没有测量布局高度与 390px 溢出；
   - M-5 只做了「文案集中在 `copy.js` + 按 `analysis.status` 分支」的静态核对，未看渲染结果；
   - M-2 只做了接口层（批量刷新端点）与代码层（单定时器 + `document.hidden` 停止）验证，未实跑浏览器定时器。
4. **390px 窄屏无横向溢出为人工验收项**：CSS 在 ≤767px 做了表格→卡片转换，但未接入真实浏览器做像素级回归；本轮未用 `overflow-x:hidden` 掩盖任何溢出（该属性是既有代码，未改动）。
5. **对比度 / 视觉稿还原度**：未做自动化对比度检测与像素比对，仅按 `docs/ux/design-spec.md` 的 token 手工实现。
6. **性能与并发**：未做压测；单进程 + 本地文件，未验证多实例部署、并发写放大、大文件（接近 20 MB）上传吞吐。
7. **单页前端的交互分支**（弹窗、轮询、身份切换）未做浏览器端自动化，靠 API 层用例与手工启动检查覆盖。
8. **`localhost` 之外的网络异常**（如 TLS 证书错误）只在诊断项里实现，未在测试中构造真实证书错误场景。
9. **L-1~L-9 未处理**：任务书只列 9 项（B-1/B-2/M-1~M-5/U-1/U-2），L-2/L-3/L-7（与 M-4 同源）本轮未改；复评若按评审 §6 从严要求，可能仍被指出。


## 4. 结论

`npm test` 退出码 0，**72/72 通过**（连续 5 次运行全绿）；`npm start` 可正常启动并对外提供页面与 API。mock 模式下的主链路、边界与失败分支均已由真实运行的测试覆盖；`real` 模式为契约级验证。真实实例联调、浏览器视觉/窄屏验收仍未执行（见第 3 节）。

---

## 5. 本轮缺陷复现与回归（先复现 → 再修复 → 再回归）

### 5.1 复现方式

- 探针脚本：`node scripts/repro-defects.js`（零依赖，Http + 模块级 + CSS 级联三段），对 B-1/B-2/M-1/M-2/M-3/U-1/U-2 逐项打印真实观测；
- 修复前基线：把同一探针放到 `git worktree add <tmp> dbe23bf`（未修复的基线提交）里执行；
- 修复后：在当前工作分支执行同一脚本。两者输出对比见 5.2。

### 5.2 修复前 / 修复后对照（真实输出，逐条摘自探针）

| 缺陷 | 修复前（`dbe23bf`） | 修复后（本分支） |
| --- | --- | --- |
| U-2 | `卡片 kb_demo1.documentCount = 9`，`remoteDocumentCount = (字段不存在)`，`列表 total = 0`，列表可见种子 `doc_ok = false` | `documentCount = 9`，`remoteDocumentCount = 9`，`列表 total = 9`，`列表可见种子 doc_ok = true` |
| B-1 | `state = analyzing / analysis.status = partial`，`coverage = {"fetched":200,"total":1000,"ratio":0.2}`；reviewer `allowedActions = refresh,reanalyze`；`review return = 409 E_INVALID_TRANSITION`，`review reject = 409`，`review approve = 422 E_COVERAGE_TOO_LOW`；`review 审计 = []` | reviewer `allowedActions = refresh:true, reanalyze:true, approve:false, return:true, reject:true`；`review approve = 422 E_COVERAGE_TOO_LOW`（保持不变），`review return = 200 state=returned`，`review reject = 200 state=rejected`；审计 `review.return(from=analyzing)`、`review.reject(from=analyzing)` |
| M-1 | operator `allowedActions = reanalyze:true, resubmit:true`，但 `operator resubmit = 403 E_ROLE_FORBIDDEN` | `operator resubmit = 200 state=awaiting_review`（`allowedActions` 不变，说明是服务端对上了 UI，而不是藏按钮） |
| M-2 | 适配器直读远端 `parseStatus = completed`，列表仍 `parsing / pending`；`POST /api/documents/refresh = 405 E_METHOD_NOT_ALLOWED`；批量刷新后仍 `parsing / pending`（只能手点单篇 `refresh` 才变 `awaiting_review`） | `POST /api/documents/refresh = 200 {"refreshed":[…9 篇],"count":9}`；批量刷新后列表 `awaiting_review / completed`；单篇 `refresh` 行为不回归 |
| B-2 | `checkTargetParsed = {"parsed":true,"parseStatus":"completed","reason":"matched_by_keyword"}` → `pollIngest` 后 `confirmed / targetParsed=true`，写了 `ingest.done`，`message = 已入库` | `checkTargetParsed = {"parsed":null,"parseStatus":null,"reason":"not_visible_in_target"}` → 仍 `ingesting / targetParsed=null`，**未**写 `ingest.done`，`message = 移动任务已完成，但目标库中找不到同一文档（源文档已不可见），暂不计入已入库。请到 WeKnora 确认后重新轮询。` |
| M-3 | 原始 `Error / E_CONTRACT_INVALID` → 归一 `AppError / E_INTERNAL`，HTTP **500** | 原始 `AppError / E_CONTRACT_INVALID` → 归一 `E_CONTRACT_INVALID`，HTTP **502**；未预期异常仍 `E_INTERNAL / 500`，`detail.reason` 截断 |
| U-1 | `#banner hidden→flex`、`#modeBadge hidden→inline-flex`、`#connPill hidden→inline-flex`、`#modalMask hidden→none` | 四者 `hidden→none`；显示态 `#modalMask→flex`、`#banner→flex`、`#modeBadge→inline-flex`、`#connPill→inline-flex` |

补充的真实 HTTP 复核（`npm start` 起来的 mock server，`curl` 直连，节选）：

```
GET  /api/knowledge-bases            → kb_demo1 documentCount=9, remoteDocumentCount=9
GET  /api/.../documents?pageSize=100 → total=9（doc_ok/doc_huge/... 可直接进入）
POST /api/documents/<doc_huge>/refresh → state=analyzing | analysis=partial | coverage={'fetched':200,'total':1000,'ratio':0.2}
GET  /api/documents/<doc_huge> (reviewer) → [(refresh,True),(reanalyze,True),(approve,False,E_COVERAGE_TOO_LOW),(return,True),(reject,True)]
POST /api/documents/<doc_huge>/review {approve} → 422 E_COVERAGE_TOO_LOW
POST /api/documents/<doc_huge>/review {return}  → 200 returned
POST /api/documents/<doc_huge>/review {resubmit} (operator) → 422 E_COVERAGE_TOO_LOW   ← R-01 第 4 条
POST /api/documents/<doc_ok>/review  {return}  → 200 returned → operator {resubmit} → 200 awaiting_review
POST /api/documents/refresh {kbId}   → 200 {"refreshed":[...],"count":6}
GET  /styles.css                     → 含 `[hidden] { display: none !important; }`（第 37 行）与 `.modal-mask[hidden]`（第 299 行）
GET  /copy.js                        → 含 review.coverageLow / analysisFailed / reviewerOnly
```

### 5.3 新增回归用例（先红后绿，真实输出）

把本轮新增/修改的用例放到**未修复**的基线（`git worktree` 检出 `dbe23bf` + 复制新测试文件）执行，得到真实失败（`node --test test/regression.test.js test/hidden-cascade.test.js test/state-machine.test.js`）：`# tests 22 / # pass 12 / # fail 10`，失败项为：

```
not ok 1 - U-1：index.html 中带 hidden 的元素 display 计算值为 none
not ok 3 - U-1：新增 hidden 元素自动被兜底规则覆盖（不依赖逐条列举）
not ok 4 - B-1：低覆盖率文档 return 200 / reject 200 / approve 仍 422
not ok 5 - B-2：目标库同名不同 id 不得置 confirmed（不写 ingest.done）
not ok 7 - M-1：operator 的 resubmit 与 allowedActions 一致；审核结论动作仍 403
not ok 8 - M-2：列表在途文档可由批量刷新推进到真实状态（无需手点单篇）
not ok 9 - M-3：契约违例返回 502 E_CONTRACT_INVALID（refresh 与上传两条路径）
not ok 10 - U-2：卡片计数 = 列表条数，且 mock 种子文档可从列表进入
not ok 11 - 迁移表共 24 条边，且每条边都能被 resolve() 命中（逐边验证）
not ok 20 - B-1：analyzing + 分析已产出时 reviewer 可退回/可拒绝，approve 仍禁用
```

修复后同一命令（以及全量 `npm test`）全部通过：

```
$ npm test
# tests 72
# pass 72
# fail 0
# duration_ms 2396.65
```

强制覆盖对照：B-1 → `test/regression.test.js`「B-1：低覆盖率文档 return 200 / reject 200 / approve 仍 422」+ `test/state-machine.test.js` 两条 B-1 用例；B-2 → 「B-2：目标库同名不同 id 不得置 confirmed（不写 ingest.done）」+ 正向路径用例；U-1 → `test/hidden-cascade.test.js`（3 条，降级证据）；U-2 → 「U-2：卡片计数 = 列表条数，且 mock 种子文档可从列表进入」；另补 M-1/M-2/M-3/M-5。

### 5.4 必须修改的既有断言（逐条登记，禁止"改测试让测试变绿"）

| 位置 | 旧断言 | 新断言 | 原因 |
| --- | --- | --- | --- |
| `test/state-machine.test.js:33` | `LEGAL_EDGES.length === 22` | `=== 24`，且 `ctxFor` 为 `return→returned`/`reject→rejected` 补「分析已产出」上下文 | B-1 必须新增 2 条出口边（11 态不变）；逐边可解析的验证机制未变 |
| `test/api-e2e.test.js`（审计写失败用例） | `GET /api/documents` 的 `total === 0` | 先取 `before`，失败后再取 `after`，断言 `after.total === before.total` | U-2 播种后默认 mock 启动即 9 篇台账记录；用例原意是"审计不可写不得新增本地记录"，用"前后差值 0"表达更严格 |

其余既有断言**未改动**（含 `api-e2e.test.js` 的低覆盖率 `approve→422`、`state-machine.test.js` 的 `ratio 0.4` 不可 `analysis:done`、`analyzing` 下 operator 无审核动作、`real-adapter.test.js` 的错误映射与字段同构）。

