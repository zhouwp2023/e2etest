# WeKnora 管理后台 — 验收报告

日期：2026-12-13
仓库：`zhouwp2023/e2etest`，分支 `feature/weknora-mvp`
验收运行工作项：WKA-1 产品、WKA-2 UX/UI、WKA-3 全栈实现、WKA-4 缺陷修复
最终提交：`fb59bc2`（PR #2 squash merge）

## 1. 流程与产物

| 阶段 | LoopForge 运行 | 产物 |
|---|---|---|
| 产品定义 / PRD | WKA-1 `generic-product-delivery` | `docs/product/requirement.md`、`design.md`、`review.md`、`delivery.md` |
| UX/UI | WKA-2 `generic-ux-prototype` | `docs/ux/flows.md`、`design-spec.md`、`prototype/index.html` |
| 全栈实现 | WKA-3 `generic-backend-delivery` | MVP 代码、58 条测试、首轮独立评审 REJECT |
| 缺陷修复 | WKA-4 `issue-fix-production` | 9 项缺陷修复、PR #2、74 条测试、review PASS、人工验收 |

## 2. 最终验证

### 自动化

```text
cd <repo>
npm test
# 74 tests / 74 pass / 0 fail
```

- 连续运行 10 次全部通过（见 `test-report.md`）；
- 修复前基线 `dbe23bf` 的回归用例为红，修复后为绿（B-1/B-2/M-1~M-5/U-1/U-2）。

### 浏览器

- 使用 Chromium 打开 `npm start` 的 mock 实例；
- U-1 模态框：`modalMask.hidden=true` → `display:none`，页面可操作；
- U-2：知识库卡片文档数 9，详情列表 9 条，可打开；
- 桌面 1440 与窄屏 390 无页面级横向滚动；
- 原型评审 iframe 可在 LoopForge 工作台加载。

### 真实 API 全流程（mock adapter）

使用 `x-operator-name` / `x-operator-role` 走真实 HTTP 路由：

```text
创建知识库                 201
上传手工 Markdown          200
refresh → 解析完成         200
→ awaiting_review（8 chunks，coverage 100%，risk low）
reviewer approve           200
admin ingest               200
轮询 move                  200 → confirmed
audit                      8 条：
  ingest.done, ingest.submit, review.approve, analysis.done,
  parse.completed, state.reconcile, upload.markdown, parse.started
```

低覆盖率分支（200/1000，20%）：

```text
approve → 422 E_COVERAGE_TOO_LOW
return  → 200 returned
reject  → 200 rejected
```

## 3. 已知限制

- 当前环境没有真实 WeKnora 实例，`real` adapter 只做了 fake upstream 契约测试，未做真实租户联调；
- 真实 `move` 任务、目标库 `parse_status` 的行为需在真实实例上复核；
- 浏览器证据覆盖核心 U-1/U-2 与页面可用性，未做完整可访问性审计；
- 本后台是单团队本地角色模型，不是 SSO/多租户/RBAC；
- 真实 WeKnora API Key 权限需覆盖 `manage_kbs`、`ingest`、`retrieve`（具体以实例为准）。

## 4. 启动

```bash
# mock 演示
npm start
# 浏览器打开 http://127.0.0.1:3000

# 真实模式
WEKNORA_MODE=real \
WEKNORA_BASE_URL=https://your-weknora.example.com \
WEKNORA_API_KEY=... \
npm start
```

配置、身份、审核、审计说明见仓库根 `README.md`。
