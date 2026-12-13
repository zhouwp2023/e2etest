# WeKnora 知识库构建管理后台（MVP）

以 Tencent WeKnora 为知识库底座的管理后台，覆盖「接入 → 建库 → 上传 → 解析 → 初步分析 → 人工审核 → 确认入库 → 审计」的完整链路。

- 零第三方运行时依赖：只用 Node.js 内置 `http` / `fs` / `crypto` / `test`，一条命令启动
- 服务端代理 WeKnora：**API Key 只留在服务端**，浏览器只能拿到掩码（`••••` + 末 4 位）
- 默认 `mock` 模式：没有 WeKnora 实例也能完整跑通全流程，并有可复现的失败/停滞文档
- `real` 模式：按 Swagger 契约调用真实接口，接口缺失时返回可读的“能力不支持”，不伪造成功

## 快速开始

```bash
node --version    # 需要 >= 20（本项目在 v22.24.0 上验证）
npm start         # 默认 http://127.0.0.1:3000，mock 模式
npm test          # 79 个自动化测试（node:test，无外部依赖）
```

启动后打开 <http://127.0.0.1:3000>：

1. 顶部选择「当前操作人 / 角色」（operator / reviewer / admin），保存在浏览器 localStorage
2. `#/connect` 连接页：查看当前模式、地址、掩码凭据，点「测试连接」看分项诊断
3. `#/kb` 知识库：新建库、设置「入库目标库（productionKbId）」
4. `#/docs` 文档：上传文件 / 导入 URL / 手工 Markdown，进入解析与审核流程
5. `#/audit` 审计：操作人、角色、动作、时间、备注

## 配置

配置存在数据目录的 `config.json`（默认 `./.data/`，文件权限 `0600`，目录 `0700`），也可全部用环境变量覆盖。**环境变量优先于文件**。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WEKNORA_MODE` | `mock` | `mock` / `real` |
| `WEKNORA_ENDPOINT` | 空 | 实例地址，如 `http://192.168.1.10:8080`；带 `/api/v1` 会自动去掉 |
| `WEKNORA_API_KEY` | 空 | API Key 明文只在服务端内存/配置文件中，接口只返回掩码 |
| `WEKNORA_AUTH_MODE` | `apiKey` | `apiKey` → `X-API-Key`；`bearer` → `Authorization: Bearer <key>` |
| `WEKNORA_TENANT_ID` | 空 | 多租户部署时透传 |
| `WEKNORA_DATA_DIR` | `./.data` | 数据目录（`config.json`、`documents.jsonl`、`audit.jsonl` 等） |
| `PORT` | `3000` | 监听端口 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `silent`（测试用 `silent`） |
| `FETCH_CAP_CHUNKS` | `200` | 单次分析最多拉取的分块数（覆盖率分母的实际上限） |
| `RISK_CAP_COVERAGE` | `80` | 覆盖率低于该百分比时风险等级封顶为 `medium` |
| `APPROVE_COVERAGE_MIN` | `50` | 允许「通过」的最低覆盖率百分比 |
| `STALL_AFTER_MS` | `600000` | 解析超过该时长未推进即标记为「疑似停滞」 |
| `REVIEW_LOCK_MS` | `1800000` | 审核领取锁时长（毫秒）；超时自动释放并审计 |
| `MAX_UPLOAD_BYTES` | `20971520` | 单文件上限（20 MB），超限返回 413 并给出具体数值 |
| `MOCK_STAGE_MS` | `500` | mock 解析每阶段耗时；测试里设为很大值以手工 `advance` 推进 |
| `UPSTREAM_TIMEOUT_MS` | `15000` | 调用上游普通接口超时 |
| `UPSTREAM_UPLOAD_TIMEOUT_MS` | `120000` | 上传接口超时 |

### 真实模式

```bash
WEKNORA_MODE=real \
WEKNORA_ENDPOINT=http://192.168.1.10:8080 \
WEKNORA_API_KEY=sk-xxxx \
WEKNORA_AUTH_MODE=apiKey \
npm start
```

也可以在 `#/connect` 页面里填写并「保存并测试」，保存时会做地址语法校验（缺协议、含空格直接 400，不会发出任何上游请求）。

> 真实模式前置：知识库必须先在 WeKnora 完成 LLM/Embedding 模型初始化，否则真实解析会返回
> `failed to get embedding model`。本后台不管理 WeKnora 模型；完整的 Docker + API Key 验收步骤见
> [`docs/real-weknora-docker.md`](docs/real-weknora-docker.md)。

## 需要 WeKnora 侧具备的权限与接口

API Key 需要具备以下能力（缺任意一项时，页面会明确提示“能力不支持 / 未授权”，而不是把失败当成成功）：

| 能力 | 用途 | 接口 |
| --- | --- | --- |
| 知识库读写（`manage_kbs` 类权限） | 列库、建库、改库 | `GET/POST /api/v1/knowledge-bases`、`GET/PUT /api/v1/knowledge-bases/:id` |
| 知识（文档）读写与入库（`ingest` / `manage_knowledge` 类权限） | 列文档、上传、URL 导入、Markdown 建文档、解析、分块、移动入库 | `GET /api/v1/knowledge-bases/:id/knowledge`、`POST /api/v1/knowledge-bases/:id/knowledge/file|url|manual`、`GET /api/v1/knowledge/:id`、`POST /api/v1/knowledge/:id/reparse`、`GET /api/v1/knowledge/:id/chunks`、`POST /api/v1/knowledge/move`、`GET /api/v1/knowledge/move/:taskId` |
| 检索（`retrieve` 类权限，可选） | 预览/摘要类能力探测 | 以实例实际提供的检索接口为准 |

> 说明：上表按 `docs/product/design.md` §9 的 Swagger 契约实现；若实例版本缺少某个端点，适配器会返回 `E_CAPABILITY_UNSUPPORTED(503)` 并在 UI 上说明「当前实例不支持该能力」，不会写假数据。
> 新增/调整能力后可在 `#/connect` 点「测试连接」，诊断项会输出 `syntax / network / tls / http / auth / scope / capability` 七项结果。

## 角色与权限

| 动作 | operator | reviewer | admin |
| --- | --- | --- | --- |
| 上传、解析、重试解析、触发分析 | ✅ | ✅ | ✅ |
| 重新提交审核（`resubmit`，仅限"已退回"且覆盖率达标） | ✅ | ✅ | ✅ |
| 审核通过 / 退回 / 拒绝 | ❌ | ✅ | ✅ |
| 确认入库（移动到 productionKbId） | ❌ | ❌ | ✅ |

- 身份通过请求头 `x-operator-name`（URI 编码）+ `x-operator-role` 传递，由服务端校验并写入审计；越权写 `role.denied` 审计并返回 403。
- `allowedActions` 出现的能力与服务端授权一致：`resubmit` 对任意有效身份开放（守卫是"文档在 `returned` ∧ 有效分析快照 ∧ 覆盖率 ≥ `approveCoverageMin`"），通过/退回/拒绝仍仅 reviewer/admin。
- 审核人对自己上传的文档做审核时只记录 `selfReview` 标记（按 C-06 不做四眼拦截）。
- 审计为 append-only（`audit.jsonl`），不提供修改/删除路由；写审计失败时动作整体失败（无痕不动作），返回 `E_AUDIT_UNAVAILABLE`。

## 状态机

`uploaded → parsing → analyzing → awaiting_review → approved | rejected → confirmed`，另有 `returned`、`parse_failed`、`stalled`、`cancelled`、`ingesting` 分支，共 11 个状态。非法流转统一 `409 E_INVALID_TRANSITION`，并在 `allowedActions` 里返回当前角色/覆盖率/目标库下真正可点的动作，UI 据此禁用按钮并给出原因。

## HTTP 接口（服务端）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查（模式、版本、是否已配置） |
| GET/PUT | `/api/config` | 读配置（凭据只回掩码）/ 保存配置 |
| POST | `/api/config/test` | 连接诊断，返回 7 项检查 |
| GET/POST | `/api/knowledge-bases` | 列表 / 新建 |
| PUT | `/api/knowledge-bases/:id` | 改名、改描述、设 `productionKbId` |
| GET | `/api/knowledge-bases/:id/move-targets` | 合法入库目标候选（同类型） |
| GET | `/api/knowledge-bases/:id/documents` | 库内文档列表 |
| POST | `/api/knowledge-bases/:id/documents/file\|url\|markdown` | 三种上传入口 |
| GET | `/api/documents`、`/api/documents/:id` | 跨库文档列表 / 详情（含分析、审核、入库摘要） |
| POST | `/api/documents/refresh` | 批量刷新"在途"文档（`{kbId?}`，列表页轮询用；单条失败不整体失败，返回 `{refreshed:[docId], failed:[{docId,code}], count}`，`count` 只数成功项） |
| POST | `/api/documents/:id/refresh` | 同步解析状态并按需触发分析 |
| GET | `/api/documents/:id/chunks`、`/analysis`、`/ingest` | 分块、分析快照、入库进度 |
| POST | `/api/documents/:id/analyze` | 手动重跑分析 |
| POST | `/api/documents/:id/review` | `approve` / `return` / `reject` / `resubmit`（退回/拒绝需 ≥10 字说明） |
| POST | `/api/documents/:id/retry` | 解析失败重试 |
| POST | `/api/documents/:id/claim-review` | Reviewer/Admin 领取审核；他人变为只读 |
| POST | `/api/documents/:id/release-review` | 本人释放；Admin 可 `{force:true}` 强制释放 |
| POST | `/api/documents/:id/ingest` | 确认入库（仅 admin），轮询移动任务 |
| GET | `/api/audit` | 审计查询（`docId/actor/action/from/to/view/page/pageSize`；非 admin 只能看自己） |
| GET | `/api/mock/scenarios` | mock 场景码列表 |
| POST | `/api/mock/advance`、`/api/mock/reset` | mock 专用：手工推进解析/入库任务、重置种子数据 |

所有错误统一返回 `{ error: { code, message, hint, detail } }`，`code` 为稳定机器码（如 `E_NOTE_REQUIRED`、`E_BLOCKERS_PRESENT`、`E_COVERAGE_TOO_LOW`、`E_PARSE_NOT_COMPLETED`、`E_NO_INGEST_TARGET`、`E_CAPABILITY_UNSUPPORTED`）。

## Mock 模式能复现的场景

`GET /api/mock/scenarios` 列出全部场景码；上传时通过 `POST` body 的 `scenario` 字段或请求头 `x-mock-scenario` 指定，种子库里也预置了对应文档：

- 正常文档（24 分块）、解析失败、解析停滞、队列积压
- 空文档（R1 阻断）、乱码（R6 阻断）、超上限 300 分块（覆盖率 66.7% 风险封顶 medium）、巨量 1000 分块（覆盖率 20% 禁止通过）、超长分块
- 移动失败（可重试）、移动目标仍在解析中（不置 confirmed）
- `auth_401` / `forbidden_403` / `rate_429`：模拟上游鉴权与限流错误分类

页面「演示数据」徽标旁有「推进解析」按钮，等价于 `POST /api/mock/advance`，无需等待 `MOCK_STAGE_MS`。

## 测试

```bash
npm test
```

覆盖 9 个文件、79 个用例（`npm test` 实测 79 passed / 0 failed）：

- `test/config-store.test.js`：原子写与文件权限、串行写队列、JSONL 追加、掩码视图、环境变量优先级、数据目录隔离、地址归一化、schema 版本
- `test/state-machine.test.js`：11 状态 / 24 条合法边逐条驱动、非法流转、覆盖率守卫、`allowedActions` 分支（含 `analyzing + partial` 可退回/可拒绝、`returned + operator` 含 `resubmit`）
- `test/analysis.test.js`：R1/R6/R3/R5/R9/R10 规则、覆盖率阈值、确定性、规则顺序、文本归一化
- `test/mock-adapter.test.js`：种子数据、形状对齐、推进到终态、重复上传、场景可复现、移动成功/失败/目标解析中、探活
- `test/review-claim.test.js`：双会话领取、他人只读、超时释放、Admin 强制释放与审计
- `test/real-adapter.test.js`：用假 HTTP 上游验证全部契约路由、三种上传 body、鉴权头、401/403/404/409/429/5xx/超时/连接拒绝映射、能力缺失、契约违例、GET 重试
- `test/api-e2e.test.js`：真实 server 随机端口 + `fetch` 的主链路与边界（含审计 append-only、审计写失败、重复上传 409、超限 413、未配置 503、阻断项、低覆盖率 422、无目标 422、移动失败重试、目标解析中不置 confirmed、URL/Markdown/草稿、停滞与重试）
- `test/regression.test.js`：本轮缺陷回归（B-1 退回/拒绝 200 与 approve 422、B-2 同名不同 id 不置 confirmed、M-1 operator resubmit 200/403、M-2 批量刷新、M-3 502 `E_CONTRACT_INVALID`、U-2 卡片=列表、M-5 文案集中维护）
- `test/hidden-cascade.test.js`：U-1 的降级证据（无浏览器环境，按 CSS 级联规则求 `hidden` 元素的 `display` 计算值）

另有缺陷复现探针：`node scripts/repro-defects.js`（零依赖，逐项打印 B-1/B-2/M-1/M-2/M-3/U-1/U-2 的真实观测）。

## 目录结构

```
src/
  server.js             HTTP 服务、路由、身份与角色校验、静态资源
  http/                 multipart 解析、响应封装、极简路由
  domain/               状态机、分析引擎、文档/知识库服务、审计、错误码
  adapters/             real / mock 适配器与统一形状归一化
  storage/              原子 JSON/JSONL 存储、配置与仓库
public/                 单页前端（原生 JS，hash 路由，无构建）
test/                   自动化测试与 helpers（真实 server、假上游）
docs/                   已评审的产品与设计文档（不改动）
```

## 已知边界

- 只在 mock 模式端到端验证；`real` 模式用假上游验证契约，未对真实 WeKnora 实例做联调
- 不支持 SSO / 多租户切换（`tenantId` 仅透传）/ 批量操作 / 完整 RBAC
- 单进程内存 + 本地文件，适合单机演示，未做水平扩展与并发压测
