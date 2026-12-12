# 产品决策记录（人工验收补充）

来源：LoopForge `generic-product-delivery` 的产品评审节点。评审报告 `review.md` 提出 4 个阻断口径；以下为产品负责人在进入 UX / 实现前作出的裁决。实现节点以本文件补齐 `design.md` 的空白，不改变已确认的产品目标。

## D1. “确认入库”采用隔离库 → 正式库移动（Q2）

- 每个知识库可配置一个 `productionKbId`（目标正式库），上传默认进入当前隔离库。
- 确认入库调用 WeKnora `POST /api/v1/knowledge/move`，并轮询移动任务；目标库必须与源库同类型、同 embedding 模型。
- mock 模式模拟移动任务，允许完整验收。
- 没有合法目标库时，“确认入库”禁用并说明原因；不允许用本地状态伪造已入库。

## D2. 覆盖率与拉取上限常量

- `fetchCapChunks = 200`（可配置）
- `riskCapCoverage = 80`（低于 80% 风险封顶为“中”）
- `approveCoverageMin = 50`（低于 50% 禁止通过，只能退回/拒绝/重新分析）
- 审核页必须显示“已分析 X / Y 块”；`pending_review` 增加“重新分析”动作，允许补拉分块并写审计。

## D3. MVP 身份与审核责任

- 单团队、本地运行，不做 SSO / 多租户。
- 界面提供当前操作人姓名与角色选择（Admin / Operator / Reviewer），持久化到本地配置。
- 服务端校验动作角色；审核与入库审计必须记录操作人、角色、时间、动作、备注。
- 单团队 MVP 不做跨用户“领取锁”；四眼原则作为可选校验开关，默认关闭。

## D4. “已入库”完成判据

- 必须同时满足：移动任务 `completed`，且目标库该文档 `parse_status=completed`。
- `mode=reparse` 时显示“已移入正式库，目标库重新解析中”，此期间不计入“已入库”。
- mock 立即完成解析，保证演示可走通。

## D5. MVP 实现边界（防止范围膨胀）

优先交付可运行闭环：连接配置、知识库列表/创建、文档上传（文件/URL/Markdown）、解析轮询、分块/预览/分析、审核通过/退回、确认入库、审计。批量操作、复杂权限矩阵、SSO、真实实例性能压测放到后续切片；不得为了覆盖 60 条 AC 而牺牲主流程可运行性。

## D6. 真实 WeKnora 实例

当前开发环境没有真实 WeKnora 实例。实现必须提供真实 REST adapter 与 mock adapter；本地验收使用 mock。真实实例联调作为上线门槛，需提供 endpoint、API Key（`manage_kbs`/`ingest`/`retrieve` 权限）与目标知识库。
