# 测试报告 — WeKnora 知识库构建管理后台 MVP

- 运行时间：2026-12-12T14:37Z
- 运行环境：Linux，Node.js v22.24.0（`engines: node >= 20`）
- 被测代码：`/workspace/WeKnora-Admin`，分支 `feature/requirement-3-20261212-2142`
- 运行人：开发实现（自动化执行，无人工干预）

## 1. 执行命令与退出码

| # | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `npm test`（= `node --test test/*.test.js`） | 0 | 58 通过 / 0 失败 / 0 跳过，总耗时 2470 ms |
| 2 | `node --test test/config-store.test.js` | 0 | 8 通过 / 0 失败（77 ms） |
| 3 | `node --test test/state-machine.test.js` | 0 | 9 通过 / 0 失败（40 ms） |
| 4 | `node --test test/analysis.test.js` | 0 | 11 通过 / 0 失败（39 ms） |
| 5 | `node --test test/mock-adapter.test.js` | 0 | 12 通过 / 0 失败（177 ms） |
| 6 | `node --test test/real-adapter.test.js` | 0 | 9 通过 / 0 失败（2383 ms） |
| 7 | `node --test test/api-e2e.test.js` | 0 | 9 通过 / 0 失败（534 ms） |
| 8 | `npm start`（`PORT=3199 WEKNORA_DATA_DIR=/tmp/weknora-start-check`） | 0（正常启动后手动停止） | 启动日志：`WeKnora 知识库构建管理后台已启动：http://127.0.0.1:3199  mode=mock` |
| 9 | `curl /api/health`、`/`、`/api/knowledge-bases`（对 #8 实例） | 0 | HTTP 200 / 200 / 200；health 返回 `{"status":"ok","mode":"mock","version":"0.1.0"}`；首页 HTML 含「演示数据」徽标 |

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

### 2.2 状态机（9）
- 11 个状态标签齐全
- 22 条合法流转边逐条驱动（含 `cancelled → parse_failed`、`returned → awaiting_review` 等）
- 非法流转（如 `confirmed → approved`、`parsing → approved`）全部被拒
- 覆盖率守卫：`analyzing + partial` 且覆盖率 < 50% 时不可通过
- `allowedActions` 在角色/覆盖率/目标库错误三种上下文下的差异
- 退回/拒绝缺少说明（< 10 字）被拒

### 2.3 分析引擎（11）
- R1（0 分块）、R6（乱码）、R3（超长分块）、R5（空标题/极短）、R9（语言混杂）、R10（重复行）规则命中
- 覆盖率：200/300 = 66.67% → 风险封顶 `medium`；200/1000 = 20% → `partial` 且不可通过
- 同一输入两次分析结果完全一致（含 `analyzerVersion`）
- 规则触发顺序稳定（R1→R6→R3→R5→R9→R10）
- 文本归一化（全角/空白/换行）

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
⑦ 审计写不可用时动作整体拒绝（500 `E_AUDIT_UNAVAILABLE`），且不产生任何本地文档记录（无痕不动作）
⑧ URL 导入 / 手工 Markdown / 草稿提示 / 空内容 400
⑨ 停滞文档标记「疑似停滞」并可重试解析，写 `retry.parse` 审计

## 3. 未验证范围与限制（真实、不含推测）

1. **未对真实 WeKnora 实例联调**：本环境无实例，`real` 模式只通过假 HTTP 上游验证契约与错误分类；真实实例的分页字段、`parse_status` 取值、移动任务返回结构若有差异，需以实际 Swagger 为准（适配器集中在 `src/adapters/real.js` + `shape.js`，改动点单一）。
2. **平台级 API Key 权限未验证**：`manage_kbs` / `ingest` / `retrieve` 等权限项来自 `docs/product/design.md` §9，未在真实租户上核对。
3. **390px 窄屏无横向溢出为人工验收项**：CSS 在 ≤767px 做了表格→卡片转换，但未接入真实浏览器做像素级回归（无 Playwright 等依赖，符合“零依赖”约束）；自动化只覆盖了静态资源可访问与不泄漏凭据。
4. **对比度 / 视觉稿还原度**：未做自动化对比度检测与像素比对，仅按 `docs/ux/design-spec.md` 的 token 手工实现。
5. **性能与并发**：未做压测；单进程 + 本地文件，未验证多实例部署、并发写放大、大文件（接近 20 MB）上传吞吐。
6. **单页前端的交互分支**（弹窗、轮询、身份切换）未做浏览器端自动化，靠 API 层用例与手工启动检查覆盖。
7. **`localhost` 之外的网络异常**（如 TLS 证书错误）只在诊断项里实现，未在测试中构造真实证书错误场景。

## 4. 结论

`npm test` 退出码 0，58/58 通过；`npm start` 可正常启动并对外提供页面与 API。mock 模式下的主链路、边界与失败分支均已由真实运行的测试覆盖；`real` 模式为契约级验证，真实实例联调与浏览器视觉/窄屏验收仍待执行（见第 3 节）。
