# WeKnora 知识库构建管理后台 — 需求定型（requirement.md / clarify）

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.0（本节点新建；不改动仓库内 `docs/product/*`、`docs/ux/*` 已批准文档） |
| 日期 | 2026-12-12 |
| 节点 | 需求定型（clarify） |
| 平台工作项 | issue-1797077413776327000（来源：本地；外部 ID：无） |
| 工作分支 | `feature/requirement-3-20261212-2142`（基线 `weknora-admin`） |
| 仓库 | `WeKnora-Admin`（github: zhouwp2023/e2etest），根目录即应用根目录 |
| 输入 | `docs/product/decisions.md`（人工裁决，最高优先）、`docs/product/requirement.md`（PRD）、`docs/product/design.md`、`docs/ux/flows.md`、`docs/ux/design-spec.md`、`docs/ux/prototype/index.html`、本节点任务书 |
| 性质 | **需求与验收基线**。确认目标、范围、用户、边界与可测试验收标准；**不含实现代码，不含已执行验收结论** |
| 下游 | 方案/实现/测试节点：按本文件 §8 契约、§12 验收标准、§13 交付要求执行 |

## 0. 权威顺序、事实边界与本节点未做的事

### 0.1 口径优先级（冲突时自上而下裁决）

| 优先级 | 来源 | 说明 |
| --- | --- | --- |
| 1 | 本节点任务书 + `docs/product/decisions.md`（D1–D6） | 人工裁决与本次交付范围；两者冲突时以任务书为准并登记到 §14 |
| 2 | `docs/product/requirement.md`（PRD） | 产品语义基线，**不要求覆盖全部 60 条 AC** |
| 3 | `docs/ux/flows.md`（已过 UX 评审） | 交互与文案细化 |
| 4 | `docs/ux/design-spec.md` + `prototype/index.html` | 视觉语言与布局基准（**基准而非逐像素复制**） |
| 5 | `docs/product/design.md` | 技术/页面参考；其 §0.3「无偏差」、`published` 判据（"存在即入库"）、覆盖率"下限"等旧口径**已被 decisions.md D1/D2/D4 作废**，不得据其实现 |

### 0.2 本节点未做的事（不得被读作"已验证"）

1. 未编写任何业务代码，未创建 `package.json`，未运行任何测试。
2. 未连接真实 WeKnora 实例（环境无实例，见 decisions.md D6），未做接口联调、压测、AC 判定。
3. 本文中的 AC 是**验收标准本身**，不是执行结果；真实结果只能由实现/测试节点在仓库内实际运行后产出。
4. 全文不含任何凭据；API Key 一律表述为"用户提供、存服务端、不下发浏览器"。

### 0.3 与 PRD 的关系

PRD 的 60 条 AC 中，本节点只把与 **MVP 主流程闭环**相关的部分收敛为可测试标准（§12，`AC-R01`…`AC-R48`），并显式登记**不纳入本轮**的条目（§2.2）。未纳入的 AC 不得被实现节点当作隐含要求扩张范围。

---

## 1. 目标与成功判据

| 编号 | 目标 | 可度量判据（本轮可判定） |
| --- | --- | --- |
| G1 | 一份文档从提交到入库的全过程在同一条链路内可见 | 文档详情页展示：远端 `parse_status`、本地审核态、分块数、风险等级与阻断项、下一步唯一主操作；刷新后不丢 |
| G2 | 未经审核的内容不进入正式库 | 只有本地态 `approved` + 操作人为 Admin 且目标库合法时才能发起入库；入库完成需"移动任务 `completed` **且** 目标库该文档 `parse_status=completed`" |
| G3 | 解析/质量问题在入库前被拦截 | 无分块（R1）或乱码（R6）等阻断项存在时，"通过"服务端拒绝（可读原因）；覆盖率 < `approveCoverageMin` 时同样拒绝 |
| G4 | 全链路可审计 | 上传、解析完成/失败、分析、审核结论、重试、入库提交/完成/失败、配置变更均产生 append-only 审计，含操作人、角色、动作、时间、备注 |
| G5 | 无 WeKnora 实例也能完整演示与自动测试 | `WEKNORA_MODE=mock` 一条命令启动后可走通"建库→上传→解析→分析→审核退回→重审→通过→确认入库→审计"；`npm test` 全部真实运行并通过 |

**MVP 成功定义**：`npm start` 后浏览器可完成 G1–G4 的闭环；`npm test` 在无外网、无真实实例的机器上以退出码 0 通过 §12 中标注"自动化"的条目。

---

## 2. 范围

### 2.1 范围内（P0，必须全部可用）

| 编号 | 能力 | 优先级 |
| --- | --- | --- |
| S1 | 运行形态：Node.js ≥ 20、零第三方运行时依赖（仅内置 `http`/`fs`/`crypto`/`path`/`url`/`test`）、一条命令启动 | P0 |
| S2 | 服务端代理 WeKnora；API Key 只存服务端本地 JSON，永不下发浏览器；配置可读写 | P0 |
| S3 | 连接配置页：endpoint + 凭据 + 模式（mock/real）+ 测试连接 + 可读错误 | P0 |
| S4 | 知识库列表/创建（名称/描述/类型）+ 配置 `productionKbId`（入库目标） | P0 |
| S5 | 文档上传：文件（multipart）、URL、手工 Markdown；上传后进入解析流程 | P0 |
| S6 | 文档列表/详情：解析状态轮询、分块、预览、初步分析（统计/异常/阻断项）、审核 tab | P0 |
| S7 | 审核状态机：`uploaded → parsing → analyzing → awaiting_review → approved/rejected`，退回与重审路径，`confirmed` 终态；非法跳转拒绝；审核/确认/重试全部写审计 | P0 |
| S8 | 确认入库：mock 模拟移动任务并完成；real 调 `move` + 轮询任务；无合法目标时禁用并说明；目标文档 `parse_status=completed` 才置 `confirmed` | P0 |
| S9 | 审计日志：操作人、角色、动作、时间、备注；可按文档/人/动作筛选查看 | P0 |
| S10 | 当前操作人/角色：顶栏选择并持久化；服务端校验关键动作角色（审核：Reviewer/Admin；入库：Admin） | P0 |
| S11 | UI：中文、桌面优先、390 窄屏不横向溢出；覆盖空/加载/错误/解析失败/停滞状态；采用 `design-spec.md` 视觉语言 | P0 |
| S12 | 真实 adapter + mock adapter 共用同一响应信封与状态枚举；real adapter 以 fake HTTP 单测验证契约 | P0 |
| S13 | 自动化测试：`node --test`，真实 server 随机端口 + `fetch`；`npm test` / `npm start` | P0 |
| S14 | 文档：README（真实/mock 配置、Key 权限、限制）、`test-report.md`（命令/退出码/结果/未验证范围）、`implementation.md`（取舍） | P0 |

### 2.2 范围外（本轮明确不做，不得扩张）

| 编号 | 不做 | 依据 |
| --- | --- | --- |
| N1 | SSO、登录、最小账号体系、多租户、完整 RBAC、用户管理页 | decisions.md D3；任务书约束 |
| N2 | 领取锁 / 审核占用 / 超时释放 / 四眼原则强制 | decisions.md D3（不做领取锁；自审允许并可打标） |
| N3 | 批量操作（批量通过/退回/入库/重解析/删除），含"25 条拆 2 个任务" | 任务书约束；UX UID-3 |
| N4 | 分块编辑/启停/删除（乐观锁 `expected_revision`）、豁免（waive）通过 | 任务书 P0 未含；decisions.md D5 防膨胀 |
| N5 | 取消解析、删除文档/知识库、从正式库撤回/替换、版本管理 | 任务书 P0 未含 |
| N6 | 检索/问答/智能体/Wiki/FAQ、模型与向量库配置、API Key 铸造、自建 LLM 摘要 | PRD N1–N3、N10 |
| N7 | 独立概览页（P01）、独立"运行与诊断"页（P09）、能力矩阵页、CSV 导出 | 任务书未列；UX UID-1/UID-2 |
| N8 | WebSocket/SSE 实时推送（仅轮询）、多语言、主题、移动端专属界面 | PRD N6/N7/N9 |
| N9 | 真实实例联调、性能压测、可访问性工具核验 | 环境无实例（D6）；PRD AC-04/05/06/44/57–60 |
| N10 | 修改 `docs/product/*`、`docs/ux/*` 已批准文档 | 任务书约束 |

> 范围外条目如被实现节点顺手带入，不产生验收价值，且增加回归风险；需要新增必须回到需求确认。

---

## 3. 用户与角色

### 3.1 角色（3 个，本地选择，不做账号体系）

| 角色码 | 中文 | 画像 | 本轮关键能力 |
| --- | --- | --- | --- |
| `operator` | 知识运营 | 业务运营，负责提交资料、盯解析 | 浏览、上传、触发刷新/重试、重新分析 |
| `reviewer` | 领域审核员 | 业务专家，判断能否入库 | 浏览、上传、审核通过/退回/拒绝、重新分析 |
| `admin` | 平台管理员 | IT/知识库负责人 | 全部只读 + 配置连接/模式、建库、设入库目标、确认入库、审核 |

> **与 PRD 的差异**：PRD 有 4 角色（含 Viewer）。本轮以 decisions.md D3 的三角色为准，Viewer 不作为可选身份；只读页面仍对所有角色可见。登记见 §14 C-02。

### 3.2 权限矩阵与服务端校验点

`●` 允许　`—` 不允许；**"服务端校验"列标注的动作必须在服务端按请求身份拒绝，不能只靠前端隐藏按钮。**

| 能力 | operator | reviewer | admin | 服务端校验 | 失败响应 |
| --- | --- | --- | --- | --- | --- |
| 查看连接配置（掩码）、知识库、文档、分块、分析、审计 | ● | ● | ● | — | — |
| 上传文档（文件/URL/Markdown） | ● | ● | ● | 需有效身份 | 401 |
| 刷新状态 / 重试解析 / 重新分析 | ● | ● | ● | 需有效身份 | 401 |
| 审核结论（通过/退回/拒绝） | — | ● | ● | **必须校验角色** | 403 |
| 确认入库 | — | — | ● | **必须校验角色** | 403 |
| 保存连接配置 / 切换 mock-real / 建库 / 设 `productionKbId` | — | — | ● | **必须校验角色** | 403 |

### 3.3 身份传递与持久化

1. 顶栏提供"操作人姓名（自由文本，1–40 字符）+ 角色（三选一）"选择，选择结果持久化到服务端本地配置，刷新后保持。
2. 浏览器每次请求携带 `x-operator-name` 与 `x-operator-role` 两个请求头；服务端以**请求头**为身份唯一来源（不读请求体里的角色字段），校验通过后写入审计。
3. 缺少身份头或角色非法 → `401 E_IDENTITY_REQUIRED`；角色无权 → `403 E_ROLE_FORBIDDEN`；两者都要写审计（`result=denied`），便于追溯越权尝试。
4. 本机制是单机演示级身份，**不构成合规审计**；UI 与 README 必须写明该限制（不得宣称满足企业责任追溯）。

---

## 4. 术语与两层状态

| 术语 | 定义 |
| --- | --- |
| 隔离库 / 源库 | 承接上传与审核的 WeKnora 知识库，不面向业务检索 |
| 正式库 / 目标库 | `productionKbId` 指向的业务库；只能通过"确认入库"进入 |
| L1 接入态 | 远端 `parse_status`（7 值：`pending`/`processing`/`finalizing`/`completed`/`failed`/`cancelled`/`deleting`），只读 |
| L2 审核态 | 本系统准入状态（§7），**不得覆盖或伪装 L1**，页面必须同时可见 |
| 覆盖率 | 已分析分块数 / 文档总分块数；受 `fetchCapChunks` 上限约束 |
| 阻断项 | 分析规则中 `blocker` 级 finding（本轮：R1、R6），存在时禁止"通过" |
| 停滞 | L1 非终态且静默超阈值；**派生标记，不落库** |

---

## 5. 端到端主流程（含完成判据）

```
①配置连接 → ②选库/建库(+设入库目标) → ③上传(文件/URL/Markdown)
   → ④解析(轮询 parse_status) → ⑤初步分析(分块+规则)
   → ⑥审核(通过/退回/拒绝) → ⑦确认入库(move+轮询) → ⑧审计留痕
```

| 步 | 触发者 | 系统行为 | 完成判据 | 失败处理 |
| --- | --- | --- | --- | --- |
| ① 连接 | admin | 校验地址格式 → 用凭据探测知识库列表 | 探测返回 200 且能取到列表 | 401/403/404/429/5xx/超时/网络 → 可读文案 + 建议，不出现英文栈 |
| ② 库 | admin（建库/映射）；全员查看 | 列出/创建知识库；设置 `productionKbId` | 库可见；设置了目标的库可入库 | 无库 → 空态引导建库；目标非法 → 保存被拒并说明 |
| ③ 上传 | 任意身份 | 按类型调用 adapter；记录本地文档记录并绑定远端 `knowledgeId` | 拿到 `knowledgeId`，本地态 `uploaded` | 409 → 标"已存在"并指向既有文档；4xx/5xx/网络 → 可读错误，可重试 |
| ④ 解析 | 系统（轮询触发） | 刷新远端状态，推进本地态 | `parse_status=completed` → `analyzing` | `failed`/`cancelled` → `parse_failed`，展示 `error_message`，可重试 |
| ⑤ 分析 | 系统（解析完成后自动） | 拉分块（≤ `fetchCapChunks`）→ 规则计算 → 存快照 | 覆盖率 ≥ `approveCoverageMin` → `awaiting_review` | 拉取失败或覆盖率不足 → 停留 `analyzing` 并给出原因与"重新分析" |
| ⑥ 审核 | reviewer/admin | 结论 + 备注写本地，`approved`/`returned`/`rejected` | 结论落库且审计有记录 | 阻断项/覆盖率不足 → 拒绝并说明；备注缺失 → 400 |
| ⑦ 入库 | admin | 解析 `move-targets` → 提交 `move` → 轮询进度 → 复核目标库 | 任务 `completed` **且**目标库该文档 `parse_status=completed` → `confirmed` | 无合法目标 → 422 + 说明；任务 `failed` → `ingest_failed`，可重试且保留审核结论 |
| ⑧ 审计 | 系统 | append-only 写入 | 每步可查 | 审计写失败 → 该业务动作整体拒绝（无痕不动作） |

**audit 写失败策略（必须实现）**：业务动作先写 `pending` 审计，成功补写结果；审计不可写时返回 `500 E_AUDIT_UNAVAILABLE` 并拒绝该动作，保证"无痕不动作"。

---

## 6. 功能需求（FR）

### FR-01 运行与启动

- Node.js `>= 20`；除 devDependency 外的**运行时零第三方依赖**（不得引入 express/axios 等）。
- `npm start` 一条命令启动：默认端口 `3000`（`PORT` 可覆盖，`PORT=0` 支持随机端口），启动后打印监听地址与当前模式。
- 静态资源由同一进程提供（`/` 返回中文管理界面），无需构建步骤、无需外部 CDN。
- 数据目录由 `WEKNORA_DATA_DIR` 指定（默认仓库内 `.data/`，必须 `.gitignore`）。
- 启动时若数据目录不可写，必须启动失败并给出可读原因（不静默降级）。

### FR-02 服务端代理与配置存储

- 浏览器只与本服务同源通信；不得直连 WeKnora（无 CORS、无凭据下发明文）。
- 配置存本地 JSON（`config.json`），字段：`endpoint`、`authMode`（`apiKey`|`bearer`）、`credential`（服务端持有）、`mode`（`mock`|`real`）、`operator{name,role}`、`limits{fetchCapChunks,riskCapCoverage,approveCoverageMin,stallAfterMs}`。
- 凭据读写规则：写入接口接收明文；读取接口**只返回掩码**（`••••` + 末 4 位）；凭据不得出现在任何 API 响应、审计记录、日志、错误信息中。
- 配置支持环境变量覆盖（便于测试）：`WEKNORA_ENDPOINT`、`WEKNORA_API_KEY`、`WEKNORA_MODE`；`WEKNORA_MODE=mock` 为**默认可演示模式**（任务书要求；与 PRD §11.4「默认 real」冲突，按任务书执行，登记 §14 C-01）。
- 配置落盘使用原子写（临时文件 + rename），文件权限 `0600`。

### FR-03 连接配置与测试连接

- 页面提供：endpoint、认证方式（API Key / Bearer）、凭据输入（密码型，写入后仅显示掩码）、模式选择、保存、**测试连接**。
- 地址校验（本地、即时、不发请求）：必须 `http://` 或 `https://` 开头且含 host；不得以 `/api/v1` 结尾（自动去重并提示）；含空格/无 host → 即时红字。
- 测试连接返回结构化诊断：`{connected, latencyMs, kbCount, checks:[{id,label,status:'pass'|'fail'|'skip',advice}]}`；失败必须给出**中文可执行建议**，不得输出英文异常栈。
- 错误分类（服务端统一归一，页面按码给文案）：`E_AUTH_401`、`E_FORBIDDEN_403`、`E_NOT_FOUND_404`、`E_RATE_LIMIT_429`、`E_UPSTREAM_5XX`、`E_TIMEOUT`、`E_NETWORK`、`E_CAPABILITY_UNSUPPORTED`、`E_CONTRACT_INVALID`、`E_NOT_CONFIGURED`。
- 未配置连接时：知识库列表、上传入口等写操作必须返回 `E_NOT_CONFIGURED` 并在 UI 禁用 + 说明（不得显示"上传失败"）。

### FR-04 知识库列表与创建

- 列表字段：`id`、`name`、`description`、`type`、文档数、待审核数、`productionKbId`（是否已配目标）、更新时间。
- 创建：`name` 必填（1–80 字符）、`description` 可选（≤500）、`type` 可选（缺省 `document`）；重名/远端拒绝 → 可读错误。
- `productionKbId` 配置（Admin）：服务端校验目标存在、非源库自身、与源库同 `type`（real 模式优先用 `move-targets` 判定）；不合法 → 400 + 具体原因。
- 无库空态：文案 + "新建知识库"主按钮；403 导致的空必须显示无权限态，**不得伪装成空列表**。

### FR-05 文档上传（三种方式）

| 方式 | 接口 | 规则 |
| --- | --- | --- |
| 文件 | `multipart/form-data`，字段 `file` | 大小上限可配（默认 20 MB，`limits.maxUploadBytes`）；超限 → 413/400 + 具体上限值；保留原始文件名 |
| URL | JSON `{url, title?}` | `url` 必须是 http(s)；重复（远端 409）→ `E_DUPLICATE_DOCUMENT` + 指向既有文档 |
| 手工 Markdown | JSON `{title, content, status:'draft'\|'publish'}` | `content` 非空且 ≤200000 字符；`status` 默认 `publish`；选择 `draft` 时 UI 必须提示"暂不参与检索" |

- 三种方式成功后：创建本地 `DocumentRecord`（`knowledgeId` 必填，缺失视为 `E_CONTRACT_INVALID` 并写审计），L2 = `uploaded`。
- 逐条独立成败；本轮 UI 不做队列并发，但**服务端必须每请求独立**，一条失败不影响其他请求。
- 上传后自动触发一次解析状态刷新（无需用户手动点）。

### FR-06 文档列表与详情（含轮询）

- 列表字段：标题、来源（文件/URL/手工）、大小、上传人、L1 阶段、L2 审核态、分块数、风险等级、更新时间；支持按 L2 状态筛选。
- 详情必须同屏可见：文件名/标题、来源、大小、上传人、上传时间、L1 `parse_status` 与错误信息、L2 状态、分块数、覆盖率、风险等级 + findings、分块抽样、审核结论历史、**唯一主操作**。
- 轮询契约（前端）：`parsing` 3s/次、`analyzing` 3s/次、`ingesting` 2s/次；停滞标记后 10s/次；页面隐藏或离开即停；连续失败按 2/4/8/16s 退避、上限 60s。
- 停滞：L1 非终态且 `last_activity_at`（或无该字段时最近一次状态变化）静默超过 `limits.stallAfterMs`（默认 600000ms）→ 展示"疑似停滞 + 已静默 X 分钟"，**不自动取消**，仍可查看分块与阶段信息。
- 状态校正：每次刷新以远端为准；本地与远端不一致时按远端更新，并写 `state.reconcile` 审计。

### FR-07 分块与预览

- 分块列表：`text`/`summary` 等类型、`index`、长度、`is_enabled`、`index_status`、内容预览（首 200 字符）；点击可展开完整内容与单块详情。
- 分页：`page`/`pageSize`（默认 20，上限 100）。
- 无分块时的两种语义必须区分：未解析完成 → "解析完成后可查看分块"；已 `completed` 但 0 块 → 按 R1 阻断项呈现并给"重新解析/重试"。
- 原文预览：real 模式调用 `GET /knowledge/{id}/preview`（能力可选）；端点不存在 → `E_CAPABILITY_UNSUPPORTED` + "该 WeKnora 实例不支持原文预览"；**不得伪造预览内容**。

### FR-08 初步分析（服务端计算、确定性）

**输入**：文档元信息（`file_size`、`file_type`、`parse_status`、`error_message`、`last_activity_at`）+ 分块集合（`id`、`index`、`type`、`content`、`is_enabled`、`index_status`）+ `total`/`fetched`。

**输出**：

```
{
  risk: 'high' | 'medium' | 'low',
  coverage: { fetched, total, ratio },
  stats: { chunkCount, totalChars, avgLen, maxLen, byType, disabledCount, notReadyCount, dupRatio },
  findings: [ { ruleId, severity, title, evidence, chunkRef?, action } ],
  analyzerVersion, analyzedAt
}
```

**规则（硬性最小集，阈值全部参数化）**：

| 规则 | 判定 | 严重度 | 证据 |
| --- | --- | --- | --- |
| R1 解析结果为空 | `completed` 且分块数 = 0 | blocker | `chunkCount=0` |
| R6 乱码/不可读 | 控制字符（除 `\n`/`\t`）占比 > 1%，或含 U+FFFD，或异常语种字符占比 > 40% | blocker | `chunkId` + ≤80 字片段 |
| R3 超长分块 | 单块内容长度 > 2000 字符 | warning | `chunkId` + 长度 |
| R5 重复分块 | 归一化（`trim` → 空白折叠 → 全角转半角 → 小写）后去重，减少比例 > 20% | warning | 2 个重复块 ID |
| R9 摘要缺失 | 无 `summary` 类型分块 | info | — |
| R10 多媒体块异常 | `image_ocr` 且内容为空 | info | `chunkId` 列表 |

**风险合成**：任一 blocker → `high`；≥2 warning → `medium`；否则 `low`；覆盖率 < `riskCapCoverage`（默认 80%）时**最高只能 `medium`**。

**常量（decisions.md D2，可配）**：

| 常量 | 默认 | 作用 |
| --- | --- | --- |
| `fetchCapChunks` | 200 | 单次分析最多拉取分块数；`total > cap` 时必须显示"已分析 X / Y 块（Z%）" |
| `riskCapCoverage` | 80（%） | 低于此值风险封顶"中" |
| `approveCoverageMin` | 50（%） | 低于此值**禁止通过**，只能退回/拒绝/重新分析 |

**确定性**：同一输入（文档快照 + 分块集合 + `analyzerVersion`）输出必须完全一致，无随机、无时间依赖（`analyzedAt` 除外）。

**失败**：分块拉取失败 → 停留 `analyzing`，`analysis.status='failed'`，给"重新分析"；不得因此把文档推进到 `awaiting_review`。

### FR-09 审核状态机与动作

见 §7。要求：

1. 状态迁移只允许 §7 表中的边；其余一律 `409 E_INVALID_TRANSITION`，响应含 `allowedActions` 便于 UI 渲染。
2. 退回、拒绝**必须带备注**：非空且 ≥10 字符（按 PRD AC-37），否则 `400 E_NOTE_REQUIRED`；备注随结论入库并进审计。
3. 通过守卫（服务端强制）：`parse_status=completed` ∧ 无 blocker ∧ 覆盖率 ≥ `approveCoverageMin`；任一不满足 → `422` + 具体原因码（`E_BLOCKERS_PRESENT` / `E_COVERAGE_TOO_LOW` / `E_PARSE_NOT_COMPLETED`）。
4. 本轮**不实现豁免**：有阻断项即不可通过（登记 §14 C-05）。
5. `awaiting_review` 必须提供"重新分析"动作（D2），迁移到 `analyzing` 并写审计。
6. 审核结论历史保留（含已被覆盖的旧结论），详情页可见。

### FR-10 确认入库

- 前置（服务端 + UI 双重）：L2 = `approved`；身份为 `admin`；`productionKbId` 已配置且合法（real 模式以 `GET /knowledge-bases/:id/move-targets` 判定，mock 由 adapter 计算）；当前文档 `parse_status=completed`。
- 不满足时："确认入库"按钮禁用，并**列出具体原因**（未配置正式库 / 目标与源库类型或 embedding 模型不一致 / 文档未解析完成 / 角色不足）；接口返回 `422 E_NO_INGEST_TARGET` 或对应码。
- 提交：`POST /knowledge/move`（`mode` 必填，默认 `reuse_vectors`）；mock 由 adapter 生成任务并推进；随后轮询 `GET /knowledge/move/progress/{taskId}`，UI 展示 `progress`/`processed`/`total`。
- 完成判据（D4，硬性）：任务 `completed` **∧** 目标库中该文档 `parse_status=completed` → `confirmed`；若任务完成但目标文档仍在解析，保持 `ingesting` 并显示"已移入正式库，目标库解析中（暂不计入已入库）"。
- 任务 `failed` → `ingest_failed`，保留审核结论，可重试（新任务）；重试写审计。
- 入库过程中禁止对同一文档再次提交入库（`409`），避免重复任务。

### FR-11 审计日志

- append-only：只提供 `POST`（内部写）与 `GET`（查询）；**不得提供修改/删除接口**（调用方无法构造删除请求；服务端无对应路由）。
- 字段：`id`、`at`（ISO8601 含时区）、`actor`、`role`、`action`、`targetType`、`targetId`、`note`、`result`（`success`/`failed`/`denied`）、`source`（`real`/`mock`）、`detail`（脱敏摘要）。
- 最小动作集：`config.change`、`mode.change`、`kb.create`、`kb.update_target`、`upload.file`、`upload.url`、`upload.markdown`、`parse.started`、`parse.completed`、`parse.failed`、`analysis.done`、`analysis.failed`、`review.approve`、`review.return`、`review.reject`、`review.reanalyze`、`review.resubmit`、`ingest.submit`、`ingest.done`、`ingest.failed`、`retry.parse`、`retry.ingest`、`state.reconcile`、`role.denied`、`transition.denied`。
- 查询：按 `docId`、`actor`、`action`、`from`/`to` 筛选，时间倒序；详情页"审计"tab 只显示该文档记录。
- 审计与导出内容必须脱敏：不含凭据、不含完整分块正文（只存摘要）。

### FR-12 UI 与状态呈现

- 页面集合（可实现为单页多视图，路由可收藏）：
  1. 连接配置（未配置时为落点）；
  2. 知识库列表（含新建、设置入库目标）；
  3. 知识库详情（文档列表 + 上传入口）；
  4. 上传表单（文件/URL/Markdown 三选一）；
  5. 文档详情（概览 / 分块 / 分析 / 审核 / 审计 五个视图）；
  6. 审计日志列表。
- 顶栏常驻：产品名、当前操作人 + 角色（可切换）、模式徽标（`真实`/`演示数据`，mock 下不可关闭）、连接状态胶囊。
- 六类状态必须逐页覆盖：空、加载、错误（三段式：发生了什么→影响什么→现在点哪个）、解析失败（含 `error_message` 与重试）、停滞（积压/卡死或"疑似停滞"）、无权限（不得伪装为空态）。
- 视觉：采用 `design-spec.md` 的 token（中性底色 + 单一蓝色主色 + 语义色固定映射）、状态三层冗余（图标 + 中文文案 + 颜色）、行高与字号梯度；**不要求逐像素复制 `prototype/index.html`**。
- 窄屏 390px：不得出现横向滚动条；表格转卡片、主操作按钮可达；"阶段/准入"仍是两个独立字段，不得合并。
- 破坏性/不可逆动作（通过、拒绝、确认入库、重新解析）需二次确认弹窗，弹窗内复述关键信息（目标库、条数、影响）。
- 文案集中在一个词表模块，便于校对；禁止英文异常栈、"未知错误"、"暂无数据"。

---

## 7. 状态机（L2 审核态）

### 7.1 状态枚举（11 个持久状态）

| 状态 | 中文 | 进入条件 | 终态 |
| --- | --- | --- | --- |
| `uploaded` | 已提交待解析 | 拿到远端 `knowledgeId` | 否 |
| `parsing` | 解析中 | 远端 `parse_status ∈ {pending, processing, finalizing}` | 否 |
| `parse_failed` | 解析失败 | 远端 `failed`，或 `cancelled`（按失败处理，原因="远端已取消"） | 否（可重试） |
| `analyzing` | 分析中 | 远端 `completed`，开始拉分块/计算 | 否 |
| `awaiting_review` | 待审核 | 分析完成且覆盖率 ≥ `approveCoverageMin` | 否 |
| `returned` | 已退回 | Reviewer 退回（备注必填） | 否 |
| `approved` | 已通过待入库 | Reviewer/Admin 通过（守卫满足） | 否 |
| `rejected` | 已拒绝 | Reviewer/Admin 拒绝（备注必填） | **是** |
| `ingesting` | 入库中 | Admin 确认入库，`move` 任务已提交 | 否 |
| `ingest_failed` | 入库失败 | 任务 `failed` 或目标库不合法（提交前拦截则不入此态） | 否（可重试） |
| `confirmed` | 已入库 | 任务 `completed` ∧ 目标文档 `parse_status=completed` | **是** |

派生标记（不落库，只影响文案与守卫）：`stalled`、`coverage_low`、`self_review`、`target_parsing`（`ingesting` 且目标文档未 `completed`）。

### 7.2 合法迁移表（`from` → 事件 [守卫] → `to`）

| from | 事件 | 守卫 | to | 副作用 |
| --- | --- | --- | --- | --- |
| `uploaded` | 刷新 | 远端非终态 | `parsing` | 审计 `parse.started`（每文档首次一次） |
| `uploaded` | 刷新 | 远端 `completed` | `analyzing` | 审计 `parse.completed`，自动触发分析 |
| `uploaded` | 刷新 | 远端 `failed`/`cancelled` | `parse_failed` | 审计 `parse.failed`，存 `error_message` |
| `parsing` | 刷新 | 远端 `completed` | `analyzing` | 审计 `parse.completed`，自动触发分析 |
| `parsing` | 刷新 | 远端 `failed`/`cancelled` | `parse_failed` | 审计 `parse.failed` |
| `parsing` | 静默超阈值 | — | （不变，标记 `stalled`） | 不写审计（派生） |
| `parse_failed` | 重试解析 | 远端可重试 | `parsing` | 远端 `reparse`（real）或 mock 重置；审计 `retry.parse` |
| `analyzing` | 分析完成 | 覆盖率 ≥ `approveCoverageMin` | `awaiting_review` | 存分析快照；审计 `analysis.done` |
| `analyzing` | 分析失败/低覆盖 | 覆盖率 < `approveCoverageMin` 或拉取失败 | （停留 `analyzing`） | 审计 `analysis.failed`；`analysis.status='failed'/'partial'` |
| `analyzing` | 重新分析 | 身份有效 | `analyzing` | 重算快照；审计 `review.reanalyze` |
| `awaiting_review` | 通过 | `parse_status=completed` ∧ 无 blocker ∧ 覆盖率 ≥ `approveCoverageMin` ∧ 角色 ∈ {reviewer, admin} | `approved` | 结论 + 审计 `review.approve`（含 `self_review`） |
| `awaiting_review` | 退回 | 备注 ≥10 字 ∧ 角色 ∈ {reviewer, admin} | `returned` | 结论 + 审计 `review.return` |
| `awaiting_review` | 拒绝 | 备注 ≥10 字 ∧ 角色 ∈ {reviewer, admin} | `rejected` | 结论 + 审计 `review.reject` |
| `awaiting_review` | 重新分析 | 角色 ∈ {reviewer, admin} | `analyzing` | 审计 `review.reanalyze` |
| `returned` | 重新分析 | 身份有效 | `analyzing` | 审计 `review.reanalyze` |
| `returned` | 重新提交审核 | 存在有效分析快照 ∧ 覆盖率达标 | `awaiting_review` | 审计 `review.resubmit` |
| `returned` | 拒绝 | 备注 ≥10 字 ∧ 角色 ∈ {reviewer, admin} | `rejected` | 审计 `review.reject` |
| `approved` | 确认入库 | 角色 = admin ∧ 目标合法 ∧ `parse_status=completed` | `ingesting` | 建 `move` 任务；审计 `ingest.submit` |
| `ingesting` | 轮询 | 任务 `completed` ∧ 目标文档 `completed` | `confirmed` | 审计 `ingest.done`（记录目标库） |
| `ingesting` | 轮询 | 任务 `completed` ∧ 目标文档未 `completed` | （停留，`target_parsing`） | 显示"目标库解析中"；不计入已入库 |
| `ingesting` | 轮询 | 任务 `failed` | `ingest_failed` | 审计 `ingest.failed`，保留结论 |
| `ingest_failed` | 重试入库 | 目标仍合法 ∧ 角色 = admin | `ingesting` | 新任务；审计 `retry.ingest` |

**所有未列出的迁移均为非法**：返回 `409 E_INVALID_TRANSITION`，响应体含 `currentState`、`allowedActions[]`、可读原因；同时写审计 `transition.denied`（`result=denied`）。典型必须被拒的例子：`awaiting_review → confirmed`、`uploaded → approved`、`approved → confirmed`（跳过入库）、`rejected → approved`、`confirmed → *`、`parse_failed → awaiting_review`。

### 7.3 状态 × 主操作（UI 唯一主按钮由状态推导）

| 状态 | 主操作 | 次要操作 |
| --- | --- | --- |
| `uploaded` / `parsing` | 刷新状态（自动轮询，无需用户点） | 查看分块（未完成时说明） |
| `parse_failed` | 重试解析 | 查看远端错误 |
| `analyzing` | 重新分析（失败/低覆盖时） | 查看已有分块 |
| `awaiting_review` | 通过（受守卫） | 退回、拒绝、重新分析 |
| `returned` | 重新分析 / 重新提交审核 | 拒绝 |
| `approved` | 确认入库（Admin，受守卫） | 查看分析 |
| `ingesting` | 查看进度（自动轮询） | — |
| `ingest_failed` | 重试入库（Admin） | 查看失败原因 |
| `confirmed` / `rejected` | 只读 | 查看审计 |

---

## 8. 内部 HTTP API 契约（实现必须提供；测试按其断言）

### 8.1 通用

- 前缀 `/api`，JSON 请求/响应（文件上传为 `multipart/form-data`）。
- 成功：`200/201` + `{"ok":true,"data":<...>}`
- 失败：`{"ok":false,"error":{"code":"E_XXX","message":"中文可读说明","hint":"下一步建议","detail":{...}}}`，HTTP 状态码与码对应（400/401/403/404/409/413/422/429/500/502/503/504）。
- 身份头：`x-operator-name`、`x-operator-role`（`operator|reviewer|admin`）。
- 所有时间字段 ISO8601 字符串（UTC，含 `Z`）；UI 转换为本地时区展示。

### 8.2 端点

| 方法 | 路径 | 用途 | 关键规则 |
| --- | --- | --- | --- |
| GET | `/api/health` | 健康检查 | 返回 `{status:'ok', mode}` |
| GET | `/api/config` | 读配置 | 凭据只回掩码 |
| PUT | `/api/config` | 写配置 | Admin；校验 endpoint 格式；身份以请求头为准（不接受 body 内的角色） |
| POST | `/api/config/test` | 测试连接 | 返回 §FR-03 诊断结构；失败也是 `200` + `data.connected=false` |
| GET | `/api/knowledge-bases` | 库列表 | 未配置 → 503 `E_NOT_CONFIGURED` |
| POST | `/api/knowledge-bases` | 建库 | Admin；`name` 必填 |
| PUT | `/api/knowledge-bases/:id` | 设 `productionKbId`（及描述） | Admin；目标校验 |
| GET | `/api/knowledge-bases/:id/documents` | 文档列表 | 支持 `state` 筛选与分页 |
| POST | `/api/knowledge-bases/:id/documents/file` | 上传文件 | multipart；上限；409 重复 |
| POST | `/api/knowledge-bases/:id/documents/url` | URL 导入 | 409 重复 |
| POST | `/api/knowledge-bases/:id/documents/markdown` | 手工 Markdown | `content` 必填，`status` 默认 `publish` |
| GET | `/api/documents/:id` | 文档详情 | 含 L1/L2、分析摘要、`allowedActions` |
| POST | `/api/documents/:id/refresh` | 刷新远端状态并推进状态机 | 幂等；写 `state.reconcile`（若校正） |
| GET | `/api/documents/:id/chunks` | 分块分页 | `page`/`pageSize`(≤100) |
| GET | `/api/documents/:id/analysis` | 分析快照 | 未分析 → 404 + 可读说明 |
| POST | `/api/documents/:id/analyze` | 重新分析 | 身份有效；写审计 |
| POST | `/api/documents/:id/review` | `{decision:'approve'\|'return'\|'reject', note}` | 角色 + 守卫 + 备注长度 |
| POST | `/api/documents/:id/retry` | `{target:'parse'}` | 状态守卫；写审计 |
| POST | `/api/documents/:id/ingest` | 确认入库（含从 `ingest_failed` 重试） | 状态 ∈ {`approved`,`ingest_failed`} ∧ Admin ∧ 目标合法 ∧ `parse_status=completed`；`ingesting` 期间重复提交 → 409 |
| GET | `/api/documents/:id/ingest` | 入库进度 | 返回任务状态/进度/目标库/`targetParsed` |
| GET | `/api/audit` | 审计查询 | `docId`/`actor`/`action`/`from`/`to`/`page` |
| GET | `/api/mock/scenarios` | mock 场景列表 | 仅 mock 模式 |
| POST | `/api/mock/advance` | 手动推进 mock 时钟/解析/任务 | 仅 mock；`{docId?,steps?}` |
| POST | `/api/mock/reset` | 重置演示数据 | 仅 mock；Admin |

> 端点集合是本轮**最小**契约：可以增加（如 `/api/documents` 全局列表），不得删减或改名，否则 E2E 断言与下游测试失效。

---

## 9. 适配器契约

### 9.1 统一语义（业务层只依赖这层）

`probe`、`listKbs`、`createKb`、`getKb`、`listDocuments`、`getDocument`、`uploadFile`、`importUrl`、`createMarkdown`、`listChunks`、`getChunk`、`listMoveTargets`、`moveDocuments`、`getMoveProgress`、`reparse`、`getPreview`（可选能力）。

- 业务层**不得出现 `if (mock)` 分支**；模式差异只能存在于 adapter 实现内部。
- 两适配器必须返回**同一数据结构**（字段名、枚举值、时间格式一致），并共用同一错误码表。
- 每个响应附带 `source: 'real' | 'mock'`，审计与 UI 模式徽标据此显示。

### 9.2 real adapter

基址：`{endpoint}/api/v1`（endpoint 已含 `/api/v1` 时去重）。

认证：`authMode='apiKey'` → `X-API-Key: <credential>`；`authMode='bearer'` → `Authorization: Bearer <credential>`。平台级 Key 需 `X-Tenant-ID` 时作为可选配置（本轮不强制）。

本轮**必须实现**的端点（任务书给定，其余以官方 Swagger 与 `design.md` §9 为准）：

| 用途 | 方法与路径 |
| --- | --- |
| 知识库列表 / 探测 | `GET /api/v1/knowledge-bases` |
| 创建知识库 | `POST /api/v1/knowledge-bases` |
| 文档列表 | `GET /api/v1/knowledge-bases/:id/knowledge` |
| 上传文件 | `POST /api/v1/knowledge-bases/:id/knowledge/file`（multipart） |
| URL 导入 | `POST /api/v1/knowledge-bases/:id/knowledge/url` |
| 手工 Markdown | `POST /api/v1/knowledge-bases/:id/knowledge/manual` |
| 文档详情（轮询） | `GET /api/v1/knowledge/:id` |
| 分块列表 | `GET /api/v1/chunks/:knowledgeId` |
| 入库目标 | `GET /api/v1/knowledge-bases/:id/move-targets` |
| 执行入库 | `POST /api/v1/knowledge/move`（`mode` 必填，`knowledge_ids` 1..20） |
| 入库进度 | `GET /api/v1/knowledge/move/progress/:taskId` |
| 重新解析（可选） | `POST /api/v1/knowledge/:id/reparse` |
| 原文预览（可选） | `GET /api/v1/knowledge/:id/preview` |
| 解析阶段树（可选） | `GET /api/v1/knowledge/:id/spans` |

规则：

1. **能力缺失不伪造**：端点返回 404/405（或响应体表明未实现）→ `E_CAPABILITY_UNSUPPORTED`，附带"该实例/版本不支持 X"的可读说明；不得返回空数组当成功。
2. 响应信封双形态：成功 `{success:true,data:...}`（列表含 `total/page/page_size`）；错误 `{code:<int>,message,details}`；两者分别解析，解析失败 → `E_CONTRACT_INVALID`（含原始状态码，不含凭据）。
3. 错误分类：401→`E_AUTH_401`、403→`E_FORBIDDEN_403`、404→`E_NOT_FOUND_404`、409→`E_CONFLICT_409`（上传场景映射 `E_DUPLICATE_DOCUMENT`）、429→`E_RATE_LIMIT_429`、≥500→`E_UPSTREAM_5XX`、超时→`E_TIMEOUT`、网络/DNS/证书→`E_NETWORK`。
4. 超时：连接 5s、普通 15s、上传 120s（可配）。
5. 重试：仅幂等 `GET` 自动重试 2 次（退避）；`POST` 不自动重试。
6. 日志脱敏：`X-API-Key`/`Authorization` 一律替换为 `***`；错误信息不得回显凭据。

### 9.3 mock adapter

1. `WEKNORA_MODE=mock`（默认）时完整模拟，**无需任何网络**。
2. 内存数据集（可重置）：≥2 个知识库（其中一个未配入库目标）、≥6 篇文档覆盖 `pending/processing/completed/failed`、≥1 篇 0 块、≥1 篇含乱码块、≥1 篇分块数 > `fetchCapChunks`（供覆盖率用例）、≥1 篇超长块；分块含 `text`/`summary`/`image_ocr`。
3. 上传后解析**异步推进**：默认每阶段固定短间隔（如 500ms，可配 `MOCK_STAGE_MS`）从 `pending → processing → finalizing → completed`；同时提供**手动推进**（`POST /api/mock/advance`）以保证测试确定性，测试不得依赖长睡眠。
4. 可复现：同一场景码 + 同一操作序列产生同一结果；场景码至少包含：`happy`、`parse_failed`、`stalled`、`empty_doc`、`garbled`、`over_cap_chunks`、`duplicate`、`no_target`、`auth_401`、`forbidden_403`、`rate_429`、`move_failed`、`move_partial`。
5. 一致性：`completed` 才能查到分块；`failed` 的分块集为空或部分，且在分析结果中标明；`move-targets` 依据同 `type`/同 embedding 计算。
6. 标识：响应含 `source:'mock'`；UI 常驻"演示数据"徽标 + 审计 `source=mock`。

---

## 10. 本地数据与安全

| 项 | 要求 |
| --- | --- |
| 运行目录 | `WEKNORA_DATA_DIR`（默认 `.data/`），`config.json`、`documents.json`、`audit.jsonl`、`analysis.json` 等；目录与文件不入版本控制 |
| 凭据 | 只存服务端；API 响应仅掩码；不进审计/日志/错误体；测试断言"响应中不含完整 key" |
| 审计 | 文件追加写（`audit.jsonl`），进程重启后仍可读；无更新/删除路径 |
| 并发 | 单进程；写操作串行化（简单队列/锁），避免并发上传产生重复记录 |
| 越权 | 判定在服务端，以请求头身份为准；403 时不得执行任何副作用 |
| 输入校验 | 所有外部输入（endpoint、文件名、URL、Markdown、备注、分页参数）做长度与类型校验；拒绝超长 payload |

---

## 11. 非功能约束

| 类别 | 要求 |
| --- | --- |
| 运行时 | Node ≥ 20；运行时零第三方依赖；单进程；`npm start` 即用 |
| 启动 | 冷启动到可访问 ≤ 3s（本地） |
| 响应 | 本地常规接口 P95 ≤ 300ms（mock 模式，不含人为模拟延迟） |
| 轮询 | 遵守 §FR-06 节奏；同一资源单一定时器；页面隐藏/离开即停 |
| 日志 | 结构化单行；含方法/路径/状态码/耗时/错误码；**不含凭据与分块正文** |
| 稳定性 | 任一上游异常不得导致进程崩溃或白屏；统一错误边界与可读提示 |
| 可测试性 | 端口、数据目录、模式、mock 时序均可通过环境变量控制 |
| 兼容 | Chrome/Edge/Safari 最近 2 个大版本；视口 ≥1024 完整功能，390 无横向溢出 |
| 可访问性（基础） | 主操作可用键盘 Tab 到达、焦点可见；状态不只靠颜色区分（图标 + 文案） |

---

## 12. 可验收标准（AC-R）

约定：**每条都必须可观察**；"验证方式"列写明由自动化测试还是人工检查判定。**本节点未执行任何一条**，结果由实现/测试节点产出并写入 `test-report.md`。

### A. 运行与配置（AC-R01 ~ AC-R06）

| 编号 | 前提 | 操作 | 期望（可观察） | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R01 | 全新克隆，无 `node_modules` | `npm start` | 一条命令启动，打印地址与模式；浏览器可打开中文界面 | 人工 + 启动脚本冒烟 |
| AC-R02 | 启动中 | 检查依赖 | `package.json` 无运行时第三方依赖；`node --test` 可用 | `package.json` 静态断言 |
| AC-R03 | 未配置 | 打开应用 | 落在连接配置页，说明需要"地址 + 凭据"，不展示知识库列表 | 人工 |
| AC-R04 | 输入 `localhost:8080`（无协议） | 保存/测试 | 即时校验失败并提示需含协议，**不发出上游请求** | 自动化（诊断 `checks` 断言 + 上游 fake server 未收到请求） |
| AC-R05 | 已保存凭据 | 打开任意页面 | 全局只出现掩码（末 4 位）；接口响应与页面源码中检索不到完整 key | 自动化（响应体断言 + 页面 HTML 断言） |
| AC-R06 | mock 模式 | 浏览任意页面 | "演示数据"徽标常驻；审计记录 `source=mock` | 人工 + 审计断言 |

### B. 知识库（AC-R07 ~ AC-R10）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R07 | mock，无库（重置后清空） | 打开知识库页 | 空态文案 + "新建知识库"主按钮，不出现"暂无数据" | 人工 |
| AC-R08 | 已连接 | 新建库（名称/描述/类型） | 201，列表出现该库并可进入详情 | 自动化 |
| AC-R09 | 库已存在 | 设置 `productionKbId` 为非法目标（自身/不存在/类型不符） | 400 + 具体原因；配置未被写入 | 自动化 |
| AC-R10 | 已配置目标 | 查看库详情 | 显示"入库目标：{库名}"；未配置时显示"未配置正式库"提示 | 人工 + 接口断言 |

### C. 上传（AC-R11 ~ AC-R16）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R11 | 库内 | 上传 1 个文件（multipart） | 200/201，返回本地文档记录，L2=`uploaded` 且含 `knowledgeId` | 自动化 |
| AC-R12 | 库内 | URL 导入 | 200/201，进入 `uploaded`；非法 url → 400 可读错误 | 自动化 |
| AC-R13 | 库内 | 手工 Markdown（`publish` / `draft`） | 均成功；`draft` 响应/UI 明确"暂不参与检索"；空 content → 400 | 自动化 |
| AC-R14 | 已存在的文件（mock 场景 `duplicate`） | 再次上传 | `409 E_DUPLICATE_DOCUMENT` + 指向既有文档；**不产生第二条本地记录** | 自动化 |
| AC-R15 | 超过上限的文件 | 上传 | 拒绝并提示具体上限值（取自配置，不写死） | 自动化 |
| AC-R16 | 未配置连接 | 打开上传 | 入口禁用并说明原因；接口返回 `E_NOT_CONFIGURED`（非"上传失败"） | 自动化 + 人工 |

### D. 解析状态（AC-R17 ~ AC-R21）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R17 | 文档 `uploaded` | 刷新/轮询 | 远端非终态 → L2=`parsing`；推进完成后 → `analyzing`；页面自动更新无需手动刷新 | 自动化（mock advance）|
| AC-R18 | mock `parse_failed` | 刷新 | L2=`parse_failed`，展示 `error_message`，主操作"重试解析" | 自动化 + 人工 |
| AC-R19 | `parse_failed` | 重试解析 | L2 回到 `parsing`，写审计 `retry.parse` | 自动化 |
| AC-R20 | mock `stalled`（`last_activity_at` 冻结） | 等待超过阈值或注入 | 展示"疑似停滞 + 已静默 X"，**不自动取消**，仍可查看分块/阶段 | 自动化（阈值可配小值）+ 人工 |
| AC-R21 | 远端状态与本地不一致 | 刷新 | 以远端为准更新并写 `state.reconcile` 审计 | 自动化 |

### E. 分块与分析（AC-R22 ~ AC-R28）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R22 | 解析完成 | 打开分块视图 | 分页展示类型/长度/启停/索引状态/预览；0 块时按 R1 呈现 | 自动化（接口）+ 人工 |
| AC-R23 | `completed` 且 0 块 | 触发分析 | findings 含 R1（blocker）；风险 `high`；"通过"被服务端拒绝（`E_BLOCKERS_PRESENT`） | 自动化 |
| AC-R24 | 含乱码块 | 触发分析 | findings 含 R6（blocker，含 `chunkId` 与 ≤80 字片段）；可定位到该分块 | 自动化 |
| AC-R25 | 分块数 > `fetchCapChunks` | 分析 | 返回 `coverage{fetched,total,ratio}` 且 `ratio < 100%`；UI 显示"已分析 X / Y 块（Z%）"；风险最高 `medium` | 自动化 |
| AC-R26 | 覆盖率 < `approveCoverageMin` | 尝试通过 | 服务端 `422 E_COVERAGE_TOO_LOW`；UI 主操作为"重新分析" | 自动化 |
| AC-R27 | 同一文档 | 连续分析两次 | 两次 `risk`/`findings`/`stats` 完全一致（`analyzedAt` 除外） | 自动化 |
| AC-R28 | 分块接口失败（mock 注入） | 触发分析 | L2 停留 `analyzing`，`analysis.status='failed'`，给"重新分析"，**不得进入 `awaiting_review`** | 自动化 |

### F. 审核（AC-R29 ~ AC-R34）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R29 | `awaiting_review` 且无阻断项、覆盖达标 | Reviewer 通过 | L2=`approved`；审计含 actor/role/action/note/时间；远端文档未被删除或改写 | 自动化 |
| AC-R30 | Operator 身份 | 调用通过 | `403 E_ROLE_FORBIDDEN`，状态不变，写 `role.denied` 审计 | 自动化 |
| AC-R31 | `awaiting_review` | 退回但不填备注 / 备注 <10 字 | `400 E_NOTE_REQUIRED`，状态不变 | 自动化 |
| AC-R32 | `awaiting_review` | 退回并填 ≥10 字备注 | L2=`returned`，备注落库并进审计 | 自动化 |
| AC-R33 | `returned` | 重新分析 → 重新提交审核 | 依次 `analyzing` → `awaiting_review`，两条审计（`review.reanalyze`、`review.resubmit`） | 自动化 |
| AC-R34 | 非法迁移（如 `uploaded` 直接通过、`approved` 直接确认入库） | 调用 | `409 E_INVALID_TRANSITION` + `allowedActions`，状态不变，写 `transition.denied` | 自动化 |

### G. 确认入库（AC-R35 ~ AC-R39）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R35 | `approved` 且角色为 Reviewer | 确认入库 | `403 E_ROLE_FORBIDDEN`，不创建任务 | 自动化 |
| AC-R36 | `approved` 但未配置/非法 `productionKbId` | 确认入库 | `422 E_NO_INGEST_TARGET` + 具体原因；UI 按钮禁用并说明 | 自动化 + 人工 |
| AC-R37 | `approved` + Admin + 合法目标（mock `happy`） | 确认入库 | 返回任务；轮询至 `confirmed`；`ingest.submit`/`ingest.done` 审计齐全；返回目标库 id | 自动化 |
| AC-R38 | mock `move_failed` | 确认入库 | L2=`ingest_failed`，保留审核结论；可重试且重试写审计 | 自动化 |
| AC-R39 | 任务完成但目标文档 `parse_status≠completed` | 轮询 | **不置 `confirmed`**，保持 `ingesting` 且标记 `target_parsing`，文案"目标库解析中，暂不计入已入库" | 自动化 |

### H. 审计（AC-R40 ~ AC-R42）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R40 | 完整走一遍主流程 | 查询审计 | 至少 8 条，覆盖上传、解析完成、分析、审核结论、入库提交、入库完成；字段含 actor/role/action/at/note/source | 自动化 |
| AC-R41 | 任意记录 | 尝试修改/删除 | 无此接口（405/404），且数据文件中记录数不变 | 自动化 |
| AC-R42 | 审计含凭据的接口调用 | 检查记录与响应 | 记录与响应中均不含完整凭据（仅掩码/不含） | 自动化 |

### I. UI 与状态呈现（AC-R43 ~ AC-R46，人工检查为主）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R43 | 视口 390×844 | 浏览连接页、库列表、上传、文档详情、审核、审计 | 无横向滚动条；表格转卡片；主操作可达；"阶段/准入"仍为两个字段 | 人工（截图存证） |
| AC-R44 | 各异常场景 | 逐个触发（解析失败、停滞、无权限、上游 5xx、429、未配置） | 每处都有中文三段式提示与下一步动作，无英文栈、无空白页 | 人工 + 自动化（接口错误码全覆盖） |
| AC-R45 | 各空态 | 逐个进入（无库、库内无文档、分块未就绪、分析不可用、审计无记录） | 每个都有专属文案与主行动，不出现"暂无数据" | 人工 |
| AC-R46 | 键盘 | 仅用 Tab/Enter 完成"打开文档→审核通过" | 主操作可达，焦点可见 | 人工 |

### J. 适配器契约（AC-R47 ~ AC-R48）

| 编号 | 前提 | 操作 | 期望 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-R47 | 本地 fake HTTP 上游（非真实实例） | 运行 real adapter 单测 | 断言：请求路径/方法/`X-API-Key` 头/multipart 字段、成功信封解析、`move` 与进度解析、401/403/404/409/429/5xx/超时分别归一为对应错误码、404 端点返回 `E_CAPABILITY_UNSUPPORTED` 且不伪造成功 | 自动化（`node:test` + `http.createServer`） |
| AC-R48 | 同一业务动作 | 分别跑 mock 与 real（fake） | 返回结构字段与枚举完全一致（同一断言函数两次通过） | 自动化 |

### 12.1 覆盖缺口声明（诚实边界）

- AC-R43~R46（视觉、窄屏、键盘、文案质量）由人工检查判定，测试报告须写明"人工检查，无自动化断言"。
- 真实实例相关行为（真实 `move`、真实 `parse_status`、真实权限）**不可判定**：real adapter 仅以 fake HTTP 契约测试覆盖（AC-R47）。
- 性能与可访问性专项（PRD AC-57~60）不在本轮。

---

## 13. 测试与交付要求

### 13.1 自动化测试（必须真实运行）

- 框架：内置 `node --test`；`npm test` 执行全部用例；不得使用假设结果、不得 `--test-skip` 跳过主流程用例。
- 用例分层（文件名可调整，职责不可缺）：
  1. `store/config`：配置原子写、掩码、环境变量覆盖、数据目录隔离。
  2. `state machine`：§7.2 每条合法边 + §7.2 末尾列出的非法边；备注长度；角色守卫。
  3. `mock adapter`：场景码、异步推进/手动推进、409 重复、`move` 成功/失败/部分失败、`no_target`、0 块、乱码、超上限分块。
  4. `real adapter（fake HTTP）`：AC-R47/R48。
  5. `analysis`：R1/R3/R5/R6/R9/R10、覆盖率封顶、确定性、阈值参数化。
  6. `API E2E`：启动**真实 server（随机端口）**，用 `fetch` 走完"建库→上传→解析→分析→审核退回→重审→通过→确认入库→审计"，并断言越权/非法迁移/无目标入库被拒。
- 测试隔离：每个用例使用临时 `WEKNORA_DATA_DIR`（`fs.mkdtemp`），结束后清理；不得写仓库内数据目录。
- 测试运行环境：不需要外网、不需要真实实例、不需要第三方依赖。
- `npm test` 退出码必须为 0 才算通过；任何 `not ok` 都要在报告中如实列出。

### 13.2 交付物与提交约束

| 交付物 | 要求 |
| --- | --- |
| 代码 | 全部业务代码提交到 `feature/requirement-3-20261212-2142`；不得修改 `docs/product/*`、`docs/ux/*` |
| `README.md` | 更新为真实可用：安装/启动、`mock` 与 `real` 配置、环境变量、Key 需要的 WeKnora 权限（`manage_kbs`/`ingest`/`retrieve`）、已知限制（无真实实例联调、单机身份非合规、无批量/SSO/分块编辑） |
| `test-report.md` | 记录：执行的命令、退出码、用例数（pass/fail）、关键日志摘要、**未验证范围**（真实实例、人工视觉检查项、性能） |
| `implementation.md` | 记录实现中的文档矛盾与取舍（至少包含 §14 的 C-01~C-08 落地情况） |
| `package.json` | `start`、`test` 脚本；`engines.node >= 20`；无运行时依赖 |
| `.gitignore` | 至少忽略 `node_modules/`、`.data/`、`.agentflow/`、临时测试目录 |
| MR 描述 | 包含测试命令与结果摘要；说明 mock 默认可演示、真实实例待联调 |

**禁止提交**：`.agentflow/`、`node_modules/`、运行数据（`.data/`）、任何真实凭据、`.env`。

### 13.3 完成定义（DoD）

1. §12 中标注"自动化"的 AC 全部有对应用例且 `npm test` 退出码 0。
2. `npm start` 后 mock 模式闭环可人工走通（建库→上传→解析→分析→退回→重审→通过→入库→审计）。
3. README / test-report.md / implementation.md 三份文档与实际一致（命令可复制执行）。
4. diff 自查：未改已批准文档、未提交禁止文件、无凭据。
5. 报告中不得出现"未执行却声称通过"的表述。

---

## 14. 文档冲突与取舍登记（实现节点按此执行）

| 编号 | 冲突点 | 各方口径 | 本轮裁决 | 理由 |
| --- | --- | --- | --- | --- |
| C-01 | 默认模式 | PRD §11.4："默认 real，避免误以为连真实实例"；任务书：`WEKNORA_MODE=mock` 为默认演示 | **按任务书，默认 mock** | 环境无真实实例（D6），默认 mock 才能"一条命令可演示"；用常驻"演示数据"徽标防止误认（AC-R06） |
| C-02 | 角色数量 | PRD 4 角色（含 Viewer）；decisions.md D3 三角色 | **三角色**（operator/reviewer/admin） | decisions.md 优先；Viewer 本轮无独立身份，只读能力对所有角色开放 |
| C-03 | 状态命名 | PRD/design：`pending_review`/`published`/`changes_requested`/`in_review` 等 20 态；任务书：`uploaded→parsing→analyzing→awaiting_review→approved/rejected→confirmed` | **以任务书的 11 态为准**（§7），并补齐 `returned`/`ingesting`/`ingest_failed`/`parse_failed` | 任务书是最新交付约束；11 态足以表达主流程与失败分支，避免 20 态带来的未实现空洞 |
| C-04 | 入库完成判据 | design §7.4："目标库该文档存在"；PRD §4.2⑦ + decisions.md D4："存在且 `parse_status=completed`" | **D4 口径：必须 `completed`**；`mode=reparse` 期间显示"目标库解析中，不计入已入库" | 否则会产生"已入库但检索不到"，违背产品核心主张 |
| C-05 | 豁免（waive） | PRD AC-36：阻断项可填理由豁免通过 | **本轮不实现豁免**，有阻断项即禁止通过 | 任务书未含；D5 防范围膨胀；豁免属审核例外流程，需单独评审 |
| C-06 | 领取锁 / 四眼 | PRD RR1/RR2/RR4 领取与超时；decisions.md D3 不做领取锁 | **不做**；审计记录 `self_review` 标记 | decisions.md 优先；单机本地角色无并发归属意义 |
| C-07 | 分块编辑 / 批量 / 取消解析 / 删除 | PRD §7.2 有完整副作用表 | **全部不做**（§2.2 N3/N4/N5） | 任务书 P0 未含；先保证主流程闭环可运行 |
| C-08 | 概览页 / 诊断页 / CSV 导出 | PRD §5.1 有 `/`、`/system`、导出 | **不做独立页面**；连接诊断并入连接配置页 | 任务书 P0 页面集合不含；UX UID-1/UID-2 已收敛 |
| C-09 | 覆盖率"下限"未定义 | design §7.4/§7.5 用"下限"无值 | **固定三常量** `fetchCapChunks=200`、`riskCapCoverage=80`、`approveCoverageMin=50`（D2） | 消除 AC-R25/R26 的不可判定性 |
| C-10 | `cancelled` 状态处理 | PRD 有 `parse_cancelled` 独立态 | 本轮**归入 `parse_failed`** 并注明"远端已取消" | 不做取消操作，保留可重试路径即可 |
| C-11 | 身份来源 | design BR-46 要求服务端校验但未定义来源（review B3） | **请求头姓名 + 角色 + 服务端校验 + 持久化到本地配置** | 最小可测方案；明确声明非合规审计 |

---

## 15. 未验证范围与风险

| 编号 | 项 | 影响 | 处理 |
| --- | --- | --- | --- |
| V1 | 真实 WeKnora 实例的端点存在性、字段、`move` 行为、权限范围 | real 模式可能首次运行即失败 | 能力探测 + `E_CAPABILITY_UNSUPPORTED` 可读降级；README 标注"未联调" |
| V2 | 真实 `move-targets` 约束（同 type / 同 embedding / 非临时） | 可能永远无法入库 | UI 提前显示目标是否合法并说明原因；不伪造入库 |
| V3 | 视觉/窄屏/键盘/文案质量 | 仅人工检查 | test-report 明确"人工检查，无自动化断言" |
| V4 | 性能与可访问性（PRD AC-57~60） | 无测量 | 明确不在本轮；不作性能承诺 |
| V5 | 平台级 Key 需 `X-Tenant-ID` 的场景 | 401/403 归因可能不准 | 配置留可选 tenantId；错误文案提示"平台级 Key 需空间 ID" |
| RK1 | mock 与 real 行为漂移 | 验收通过但真实不可用 | 共用信封/枚举/错误码（§9.1、AC-R48）；real 用 fake HTTP 契约测试兜底 |
| RK2 | 凭据泄露 | 严重 | §10 规则 + AC-R05/R42 自动化断言 |
| RK3 | 状态机实现与文档漂移 | 非法迁移被放行 | §7.2 逐边单测（含非法边） |

---

## 16. 待确认（不阻塞本轮，按默认执行）

| 编号 | 问题 | 默认 |
| --- | --- | --- |
| Q1 | 真实实例版本与可达性 | 按官方 Swagger（`basePath /api/v1`）实现；联调列为发布门槛 |
| Q2 | 规则阈值是否需业务校准 | 采用 §FR-08 默认值，全部参数化 |
| Q3 | 上传体积/类型白名单 | 体积 20MB 可配；类型不强制拦截，仅在 UI 提示 |
| Q4 | 是否需要审计导出 | 本轮不做；数据结构预留 |
| Q5 | 是否引入本地账号体系 | 本轮不做（三角色本地选择） |

---

## 17. 本节点交付说明

| 项 | 状态 |
| --- | --- |
| 目标与成功判据 | 已完成（§1，G1–G5 + MVP 成功定义） |
| 范围与非目标 | 已完成（§2，S1–S14 / N1–N10） |
| 用户与角色 | 已完成（§3，三角色 + 权限矩阵 + 服务端校验点 + 身份传递） |
| 边界与流程 | 已完成（§5 八步 + 完成判据 + 失败处理 + 审计写失败策略） |
| 功能需求 | 已完成（§6，FR-01~FR-12） |
| 状态机 | 已完成（§7，11 态 + 22 条迁移规则 + 非法迁移清单 + 状态×主操作） |
| 可测试契约 | 已完成（§8 内部 API、§9 适配器契约） |
| 验收标准 | 已完成（§12，AC-R01~AC-R48，标注判定方式） |
| 交付与测试要求 | 已完成（§13，命令、用例分层、报告内容、DoD、禁止提交项） |
| 文档冲突取舍 | 已完成（§14，C-01~C-11） |
| 未验证范围与风险 | 已完成（§15 V1–V5、RK1–RK3） |
| 代码/测试执行 | **本节点未执行**（不写代码、不跑测试、不连实例） |
