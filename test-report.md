# 测试报告 — WeKnora 知识库构建管理后台（MVP + 缺陷修复轮）

- 运行时间：2026-12-12（缺陷修复轮；本文件由**测试验证节点**按本轮真实运行结果重写）
- 运行环境：Linux（10 vCPU），Node.js v22.24.0，npm 10.9.9；仓库零第三方依赖（无 `node_modules`）
- 被测代码：`WeKnora-Admin`，分支 `feature/requirement-4-20261212-2306`，基线 `feature/weknora-mvp` = `dbe23bf`
- 本轮范围：B-1、B-2、M-1~M-5、U-1、U-2 + 评审残留 N-1/N-2/N-3；L-1~L-9 不在范围

## 0. 结论摘要（先看这里）

| 项 | 结论 | 依据 |
| --- | --- | --- |
| 9 项缺陷是否真修好 | **是**：基线全部复现、当前分支全部翻转 | §2 独立探针（同一脚本跑 `dbe23bf` 与 HEAD） |
| `npm test` | **74 通过 / 0 失败**，退出码 0（连续 10 次运行，2375–2487 ms） | §1 |
| 新增回归是否"先红后绿" | **是**：`regression.test.js` 在基线 1 pass / 9 fail，在本分支 10 pass；`hidden-cascade.test.js` 基线 1 pass / 2 fail，本分支 3 pass | §5 |
| 评审提出的 3 项中等残留 | **N-1/N-2/N-3 已修**并各自补了回归断言；低 5 项（N-4~N-8）未修，逐条登记 | §4、§6 |
| 浏览器级验收 | **未做**（本机确无浏览器，见 §3），U-1/M-2/M-5 为 DOM/CSS 与接口级降级证据 | §3 |
| 真实 WeKnora 实例 | **未验证**（无实例），B-2/M-3 只到契约级（fake upstream） | §3 |
| 稳定性 | 74 项断言本身稳定；但整机资源紧张时出现过 2 次"HTTP 超时类"假失败（已定位为环境停顿，非断言失败），见 §1.3 | §1.3 |

## 1. 执行命令、退出码与真实结果

### 1.1 主命令

| # | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `node --version` / `npm --version` | 0 | `v22.24.0` / `10.9.9`；`package.json` 零依赖，`test` = `node --test test/*.test.js` |
| 2 | `npm test`（连续 10 次） | 0（10/10） | **74 tests / 74 pass / 0 fail / 0 skipped**；`duration_ms` 2375.6 / 2383.7 / 2394.3 / 2398.2 / 2408.3 / 2425.1 / 2450.2 / 2486.7 / 2369.7 / 2392.2 |
| 3 | `node --test test/<file>`（逐文件） | 0 | analysis 11 / api-e2e 9 / config-store 8 / hidden-cascade 3 / mock-adapter 12 / real-adapter 9 / regression 10 / state-machine 12 = **74** |
| 4 | `node --check`（`src/domain/documents.js`、`src/adapters/shape.js`、`src/server.js`、`public/app.js`、`test/regression.test.js`） | 0 | 无语法错误 |
| 5 | `npm start`（`PORT=3411 WEKNORA_DATA_DIR=/tmp/wk-start-final`） | 0（手动停止） | 启动日志：`WeKnora 知识库构建管理后台已启动：http://127.0.0.1:3411  mode=mock` + 演示模式提示行 |
| 6 | `curl /api/health` | 0 | 200 `{"ok":true,"data":{"status":"ok","mode":"mock","source":"mock","version":"0.1.0","uptimeMs":1935,"configured":true}}` |
| 7 | `curl / /styles.css /copy.js /app.js /index.html` | 0 | 全部 200（4886B / 22655B / 5280B / 83452B / 4886B） |
| 8 | 独立探针 `node /tmp/probe-verify.js <repo>`（基线 worktree 与 HEAD 各一次） | 0 / 0 | 见 §2（探针为本次验证自写、未提交进仓库，避免与被评审方 `scripts/repro-defects.js` 互相引用） |
| 9 | `git worktree add /tmp/wk-base dbe23bf` + 复制新用例执行 | 1（预期红） | `regression`：`# tests 10 / # pass 1 / # fail 9`；`hidden-cascade`：`# tests 3 / # pass 1 / # fail 2` |
| 10 | `git push --dry-run origin HEAD:feature/requirement-4-20261212-2306` | 0 | `Everything up-to-date`（推送凭据可用） |
| 11 | `gh auth status` | 1 | `You are not logged into any GitHub hosts.` → 本环境无法创建/核验 MR |
| 12 | `which chromium chromium-browser google-chrome firefox` + `require.resolve('playwright'/'puppeteer')` | 非 0 | 均不存在（见 §3） |

### 1.2 真实 HTTP 复核（`npm start` 实例 + `curl`，节选）

```
GET  /api/knowledge-bases              → kb_demo1 documentCount=9, remoteDocumentCount=9
GET  /api/.../documents?pageSize=100   → total=9，9 篇种子均可见
    种子状态（autoAdvance）：doc_long_chunk/huge/over_cap/garbled/empty analyzing(true)，
    doc_backlog/doc_stalled parsing(false，远端 frozen/queued)，doc_parse_failed parse_failed(false)，doc_ok analyzing(true)
POST /api/documents/refresh {kbId}     → 200 count=6 failed=[]（首次推进 6 篇未分析文档）
POST /api/documents/refresh {kbId}     → 200 count=0 failed=[]（收敛，不再无限轮询）
GET  /api/documents/<doc_huge>（reviewer）
     → state=analyzing, analysis.status=partial, coverage={'fetched':200,'total':1000,'ratio':0.2}
       allowedActions=[refresh:true, reanalyze:true, approve:false(E_COVERAGE_TOO_LOW), return:true, reject:true]
POST /api/documents/<doc_huge>/review {approve} → 422 E_COVERAGE_TOO_LOW
POST /api/documents/<doc_huge>/review {return}  → 200 state=returned
POST /api/documents/<doc_huge>/review {reject}  → 200 state=rejected
GET  /styles.css                       → 第 37 行 `[hidden] { display: none !important; }`，第 299 行 `.modal-mask[hidden]{...}`
GET  /copy.js                          → coverageLow / analysisFailed / reviewerOnly 各 1 处
```

### 1.3 稳定性观察（如实记录，不掩盖）

我在这一轮跑的 18 次全量 `npm test` 中，有 **2 次**出现"HTTP 超时类"失败，且这 2 次的整轮耗时从正常的 2.4s 涨到 8–18s：

| 失败用例 | 报错 | 说明 |
| --- | --- | --- |
| `api-e2e` 主链路 | `TypeError: fetch failed`（测试自身对本地 server 的 fetch，12.5s 后失败） | 断言没被触发，是连接/进程停顿 |
| `real-adapter` 契约用例 | `AppError: E_TIMEOUT`（对 fake upstream 的请求 13.5s） | 假上游进程没有在超时窗口内被调度 |

同批次其余 16 次、以及基线 `dbe23bf` 的 5 次（58/58，2385–2456 ms）全部通过。宿主机 `free -m` 显示 7.9GB 中已用 7.5GB、swap 1GB 已满，判断为**宿主资源竞争导致的进程停顿**，不是断言或业务逻辑问题；重跑即恢复。

已做一处降低误报的夹具改动（**未放宽任何断言**）：`test/real-adapter.test.js` 的"状态码→错误码"映射用例把 `timeouts.request` 从 500ms 提到 2000ms —— 该用例只验证状态码映射、与耗时无关，500ms 在并行跑时会把 500 响应误判成 `E_TIMEOUT`（我确实遇到过一次 `HTTP 500 应归一为 E_UPSTREAM_5XX，实际 E_TIMEOUT`）。专门验证超时的用例仍用 60ms，断言未动。

## 2. 独立复现：基线（`dbe23bf`）→ 当前分支（真实输出对照）

同一支探针（真实 `createApp` + 随机端口 + `fetch`；B-2/N-1 为真实 `DocumentService` 模块调用）分别在基线 worktree 与本分支执行：

| 缺陷 | 基线实测（`dbe23bf`） | 当前分支实测 | 判定 |
| --- | --- | --- | --- |
| B-1 | `analyzing/partial`，`coverage 200/1000=0.2`；reviewer `allowedActions=[refresh,reanalyze]`；`return`→**409 E_INVALID_TRANSITION**、`reject`→**409**、`approve`→422；`review.return` 审计 0 条 | `allowedActions=[refresh:true,reanalyze:true,approve:false:E_COVERAGE_TOO_LOW,return:true,reject:true]`；`return`→**200 returned**、`reject`→**200 rejected**、`approve`→**422**；审计 `review.return detail.from=analyzing` | 已修复 |
| B-2 | `checkTargetParsed={parsed:true,reason:'matched_by_keyword'}` → `pollIngest` 置 **confirmed**、写 `ingest.done` | `parsed:null / not_visible_in_target` → 仍 `ingesting`、**不写** `ingest.done`、消息"目标库中找不到同一文档…暂不计入已入库" | 已修复 |
| M-1 | operator `resubmit`→**403 E_ROLE_FORBIDDEN** | operator `resubmit`→**200 awaiting_review**；operator `approve` 仍 **403** | 已修复 |
| M-2 | `POST /api/documents/refresh`→**405**；列表仍 `parsing/pending` | 批量刷新→**200 count=6→0**；列表变 `awaiting_review/completed` | 已修复 |
| M-3 | 带 `code` 的普通 Error → 归一 **E_INTERNAL/500** | → **502 E_CONTRACT_INVALID**；未预期异常仍 500，`detail.reason` 截断 200 字符 | 已修复 |
| U-1 | 无全局 `[hidden]` 规则；`#banner hidden→flex`、`#modeBadge/#connPill hidden→inline-flex` | `[hidden]{display:none!important}`；四元素 hidden→none，展示态仍 `flex/inline-flex` | 已修复（DOM/CSS 级证据） |
| U-2 | 卡片 `documentCount=9`、`remoteDocumentCount` 不存在、列表 `total=0`、种子不可见 | 卡片 9 / `remoteDocumentCount 9` / 列表 9 / 种子可进入 | 已修复 |
| M-4 | `README`、`implementation.md` 写"58 用例"、"22 条边"、§7 写"推送未成功/未创建 MR" | §4.3：已按真实结果改为 74 / 24 条边 / 本轮真实交付状态 | 已修复（本轮补全） |
| M-5 | `copy.js` 无 `coverageLow`/`analysisFailed` | 两键存在，含 `{fetched}/{total}/{pct}/{min}` 占位，`app.js` 按 `analysis.status` 分支引用 | 已修复（静态证据） |

## 3. 未验证范围（真实、不写成"通过"）

1. **浏览器级验收未做**：实测本机无 `chromium`/`chromium-browser`/`google-chrome`/`firefox`，也无 `playwright`/`puppeteer`，仓库零依赖无法安装。因此：
   - U-1 只有"按 CSS 级联求 `display` 声明值"的降级证据（`scripts/css-cascade.js` + `test/hidden-cascade.test.js`），**没有** `getComputedStyle`、没有布局高度测量、没有 390px 横向溢出实测；
   - M-2 的定时器行为只到"接口层 + 静态代码层"（`autoAdvance` 判定、`S.polling` 互斥、`render({skeleton:false})`），未在真实浏览器里计时；
   - M-5 只做文案键与分支引用核对，未看渲染后的 HTML。
   - 交叉验证：我没有直接相信仓库自研求值器，另用它跑了 5 组我自己构造的用例（`.banner{display:flex}` 无兜底 → `flex`；加兜底 → `none`；更高特异性非 important → 仍 `none`；更高特异性 important → `flex`；去掉 hidden → `flex`），行为符合级联规则；并把基线 `styles.css` 喂进去得到 `flex`、HEAD 得到 `none`，说明该求值器不是恒真。
2. **无真实 WeKnora 实例**（`decisions.md` D6）：B-2/M-3 只到契约级（fake upstream 或 stub 适配器）；真实实例是否回显 `knowledge_ids`、是否提供 `target_knowledge_id` 仍未知（这正是 N-1 的前提）。
3. **MR**：本节点（测试验证）时 `gh` 无登录态，当时只有分支已推送；后续「发起 MR」节点用 `git credential fill` 取凭据调 GitHub API，已确认 PR #2 `https://github.com/zhouwp2023/e2etest/pull/2`（`feature/requirement-4-20261212-2306` → `feature/weknora-mvp`，head = `d866e20`）存在且正文已按本报告更新。MR 未合并，等人工评审。
4. **未压测**：500 文档列表、200 块渲染、20MB 上传、多实例并发未验证；`syncMirrorDocs` 为串行 `await`。
5. **低优先级项未修**：N-4、N-5（仅接口形状改了 count 语义，未做 `failed` 的前端独立展示）、N-7、N-8 见 §6 台账；L-1~L-9 按任务书不在范围（L-2/L-3/L-7 仍未做）。
6. **真实模式行为变化未覆盖**：`autoAdvanceable` 对 `stallState in ('stalled','queued')` 或 `remote.frozen` 的 `parsing` 文档不再自动轮询——mock 有种子覆盖，真实实例若用这两个字段标记"暂时停滞"，其自动更新会停（仍有手动"刷新/重试解析"入口）。这是本轮为收敛轮询做的取舍，未在真机验证。

## 4. 本轮（测试验证节点）实际改动

### 4.1 N-1：目标侧 id 只认显式字段 + 入库进度说明不再谎称"已移入"

- `src/adapters/shape.js`：删除 `knowledge_ids[0]` 兜底（`knowledge_ids` 是源 id）。
- `src/domain/documents.js::pollIngest`：每次轮询同步上游显式给出的 `targetKnowledgeId`。
- `src/domain/documents.js::checkTargetParsed`：没有 `targetKbId` 时返回 `parsed:null / no_target_kb`（原先会把源文档当"目标库已入库"）。
- 消息分支：`not_in_target` 不再复用"已移入正式库，目标库解析中"，改为"核对到的文档不在目标库（可能仍在源库）…"。
- 实测：`normalizeMoveTask({knowledge_ids:['kn_src']}).targetKnowledgeId === null`；`submitIngest+pollIngest`（上游回显源 id）→ 停留 `ingesting`、不写 `ingest.done`、消息不含"已移入正式库"。

### 4.2 N-2：列表轮询收敛

- `src/domain/documents.js` 新增 `autoAdvanceable(doc)`（唯一判定源）：`uploaded` 推进；`parsing` 仅当远端未 `frozen` 且不在 `stalled/queued`；`analyzing` 仅当分析尚未产出；`ingesting` 仅当移动任务未终态。
- `summarize()`/`view()` 输出 `autoAdvance`（另补 `analysisStatus`/`ingestStatus`/`stallState`/`frozen`），`refreshInflight` 复用同一判定；返回值改为 `{refreshed, failed, count}`，`count` 只数成功项。
- `public/app.js`：列表与详情轮询都用服务端 `autoAdvance`；新增 `S.polling` 互斥；轮询重绘 `render({skeleton:false})`，不再每 3s 整页闪骨架屏；手动"刷新状态"按钮区分失败项。
- 实测：默认 mock 连续批量刷新 `count` 从修复前探针观测的 `[4,4,4]` 变为 `[0,0,0]`；`doc_huge` 这类 `analyzing+partial` 不再被批量刷新反复推进；`analysis.failed` 审计不随轮询增长（模块级：连续 3 轮 `refreshInflight` 后仍 1 条）。

### 4.3 N-3：文档与真实结果对齐

| 位置 | 旧内容 | 改为 |
| --- | --- | --- |
| `README.md:15`、`README.md:135` | `58 个自动化测试` / `8 个文件、72 个用例` | `74 个自动化测试` / `8 个文件、74 个用例` |
| `docs/technical/implementation.md:21/28` | `6 个文件 58 个用例` / `58 passed` | `8 个文件 74 个用例` / `74 passed` |
| `docs/technical/implementation.md` §5 表 | `72 通过`、`regression 8` | `74 通过`（连续 10 次全绿）、`regression 10` |
| `docs/technical/implementation.md:215`、`docs/technical/design.md:982` | `22 条边` / `22 条合法迁移` | `24 条边`（含 B-1 新增 `analyzing→returned`/`analyzing→rejected`） |
| `docs/technical/implementation.md` §7 | 旧分支/旧提交/"推送未成功、未创建 MR" | 本轮分支、真实推送状态、`gh` 未登录导致 MR 未创建、更新后的 MR 描述 |

### 4.4 测试夹具

- `test/real-adapter.test.js`：状态码映射用例 `timeouts.request` 500ms → 2000ms（理由与证据见 §1.3，断言未改）。
- `test/regression.test.js`：新增 `N-1`、`N-2` 两条回归用例，并把 `makeIngestHarness` 扩展为可注入 `moveDocuments`。

## 5. 新增/保留回归用例与"先红后绿"真实输出

### 5.1 新增（本轮）

| 用例 | 断言要点 |
| --- | --- |
| `N-1：目标侧 id 只认显式字段，且无法核实时不得宣称「已移入正式库」` | `knowledge_ids` 不当目标 id；显式 `target_knowledge_id` 被采用；上游回显源 id 时停留 `ingesting`、无 `ingest.done`、消息不含"已移入正式库" |
| `N-2：批量刷新只推进「还可能自动前进」的文档（分析与冻结/终态不再被反复轮询）` | 首屏 `doc_huge.autoAdvance=true`；一次刷新后变 `partial` 且 `autoAdvance=false`；连续 3 次批量刷新 `count=[0,0,0]`；`analysis.failed` 审计恒为 1；模块级"分析失败后不再自动重试"；前端用 `autoAdvance`/`S.polling`/`skeleton:false` |

### 5.2 基线红 → 本分支绿（真实命令与输出）

```
# 基线 worktree（dbe23bf，仅复制新用例）
$ node --test test/regression.test.js
not ok 1 - M-5：低覆盖率文案集中在 copy.js，并按 analysis.status 分支
not ok 2 - B-1：低覆盖率文档 return 200 / reject 200 / approve 仍 422
not ok 3 - B-2：目标库同名不同 id 不得置 confirmed（不写 ingest.done）
ok     4 - B-2：同一篇文档解析完成时仍正常置 confirmed（正向路径不回归）
not ok 5 - N-1：目标侧 id 只认显式字段，且无法核实时不得宣称「已移入正式库」
not ok 6 - N-2：批量刷新只推进「还可能自动前进」的文档（分析与冻结/终态不再被反复轮询）
not ok 7 - M-1：operator 的 resubmit 与 allowedActions 一致；审核结论动作仍 403
not ok 8 - M-2：列表在途文档可由批量刷新推进到真实状态（无需手点单篇）
not ok 9 - M-3：契约违例返回 502 E_CONTRACT_INVALID（refresh 与上传两条路径）
not ok 10 - U-2：卡片计数 = 列表条数，且 mock 种子文档可从列表进入
# tests 10 / # pass 1 / # fail 9

$ node --test test/hidden-cascade.test.js
not ok 1 - U-1：index.html 中带 hidden 的元素 display 计算值为 none
ok     2 - U-1：隐藏态为 none 不是靠删掉「显示态」实现（打开/展示仍为 flex）
not ok 3 - U-1：新增 hidden 元素自动被兜底规则覆盖（不依赖逐条列举）
# tests 3 / # pass 1 / # fail 2
```

本分支同一命令：`regression` 10/10 通过，`hidden-cascade` 3/3 通过，全量 `npm test` 74/74（见 §1.1）。唯一在基线也通过的是 B-2 的正向路径，符合预期（该路径本就正确）；U-1 的第 2 条在基线通过也符合预期（基线展示态本来可用，缺的是隐藏态兜底）。

### 5.3 对既有断言的改动（逐条登记）

| 位置 | 改动 | 原因 |
| --- | --- | --- |
| `test/state-machine.test.js`（上一轮已改） | `LEGAL_EDGES 22 → 24`，为 `return/reject` 补"分析已产出"上下文 | B-1 语义变更的必然结果（11 态不变、新增 2 条出口边） |
| `test/api-e2e.test.js`（上一轮已改） | 审计不可用用例由 `total === 0` 改为 `after.total === before.total` | U-2 播种后台账不再为空，"前后差值 0"更严格地表达同一意图 |
| `test/real-adapter.test.js`（本轮） | 映射用例 `timeouts.request` 500 → 2000ms | 只影响夹具超时，断言与断言目标未变（§1.3） |

未发现 `skip`/`todo`、恒真断言或 `try/catch` 吞失败。

## 6. 评审残留问题台账（N-1 ~ N-8）

| 编号 | 严重度 | 本轮处理 | 证据/说明 |
| --- | --- | --- | --- |
| N-1 | 中 | **已修** | §4.1；新增回归用例（基线红） |
| N-2 | 中 | **已修** | §4.2；批量刷新 `[4,4,4]` → `[0,0,0]`；审计不放大 |
| N-3 | 中 | **已修** | §4.3；README/implementation/design 已无"58 个/22 条边"残留（`design.md:560` 的"由 22 增至 24"是历史说明，保留） |
| N-4 | 低 | **未修（登记）** | `analysis.status='failed'` 时 `approve` 仍给 `E_COVERAGE_TOO_LOW` 文案；属措辞问题，改动会动 reasonCode 契约，本轮不动以免扩大风险 |
| N-5 | 低 | **部分修** | `refreshInflight` 已改为 `{refreshed, failed, count}`，`count` 不再计入失败项，前端 toast 区分失败数；未做逐项 failed 明细的 UI 列表 |
| N-6 | 低 | **仍缺** | 浏览器证据缺失（§3）；M-5 仍只有静态断言 |
| N-7 | 低 | **未修（登记）** | 镜像种子统一映射 `analyzing`，首屏 `doc_ok` 显示"分析中"（点开一次刷新后出结论） |
| N-8 | 低 | **未修（登记）** | 真实模式 KB 卡片计数取本地台账 0 + 旁注远端数，与"真实模式行为不变"存在张力 |

## 7. 验收判定对照（需求 §6 DoD）

| # | 判据 | 本轮核验 | 结论 |
| --- | --- | --- | --- |
| 1 | B-1/B-2/M-1/M-2/M-3/M-5 行为符合 §5 | 真实 HTTP/模块断言 + 基线对照（§2） | 满足 |
| 2 | U-1/U-2 可观察结果符合 §5 | U-2 真实 HTTP；U-1 降级为 CSS 级联断言（无浏览器） | 满足（U-1 证据降级，需人工确认可接受） |
| 3 | M-4 文档与代码一致，未实现规则已列出 | §4.3 清理 + 本文件 §3 | 满足 |
| 4 | 新增回归覆盖 B-1/B-2/U-1/U-2 且先红后绿 | §5.2 真实输出 | 满足 |
| 5 | `npm test` 退出码 0，用例数 ≥ 58+新增，0 fail | 74/74，连续 10 次（§1.1） | 满足 |
| 6 | mock server 起得来，HTTP 探针可复跑 | §1.2 | 满足 |
| 7 | 分支就绪、`.gitignore` 存在、无运行数据/凭据入库 | `git status` 仅本轮改动；`.gitignore` 覆盖 `.data/`/`node_modules/`/`.env`/`*.log`/`.agentflow/`/`tmp/` | 满足（分支已推送；MR 由「发起 MR」节点创建为 PR #2，未合并） |
| 8 | 报告无"未执行即通过"表述 | 本文件 §3/§6 显式列出未验证项 | 满足 |

## 8. 复跑方式（他人可复现）

```bash
cd WeKnora-Admin
npm test                                # 74 用例，退出码 0
node --test test/regression.test.js     # 缺陷回归（B-1/B-2/M-1/M-2/M-3/M-5/U-2/N-1/N-2）
node --test test/hidden-cascade.test.js # U-1 降级证据（CSS 级联求值）
# 先红后绿：git worktree add /tmp/base dbe23bf && cp test/regression.test.js /tmp/base/test/ && \
#           cd /tmp/base && node --test test/regression.test.js   # 期望 1 pass / 9 fail
```
