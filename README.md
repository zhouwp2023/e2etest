# 登录后空状态（最小可运行应用）

一个从零构建的最小闭环：**登录 → 受保护的首页 → 空状态 → 会话保持 → 准入拦截**。
运行时**零依赖**（只用 Node.js 内置模块），因此启动与接口测试都**不需要先 `npm install`**。

- 运行时：Node.js >= 20（在 Node 22 上验证）
- 端口默认 `3000`，监听 `127.0.0.1`
- 无数据库、无外部身份提供方、无构建步骤

## 1. 一键启动

```bash
npm start
# 或：node src/server.js
```

启动后打印：

```
Listening on http://127.0.0.1:3000
```

| 地址 | 说明 |
| --- | --- |
| `http://127.0.0.1:3000/login` | 登录页（公开） |
| `http://127.0.0.1:3000/` | 首页（登录后默认页，需要会话） |
| `http://127.0.0.1:3000/healthz` | 就绪探针（公开，返回 `ok`） |

可用环境变量：

| 变量 | 默认 | 用途 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口（CI 并行时请显式指定） |
| `HOST` | `127.0.0.1` | 监听地址 |
| `APP_TEST_USER` / `APP_TEST_PASSWORD` | 未设置 | 同时设置时**替换**内置开发账号；密码在启动时于内存内哈希，不落盘、不打印 |
| `NODE_ENV` | 未设置 | 设为 `production` 时禁用 `?simulate=error` 故障注入 |

## 2. 测试账号（开发态 fixture）

| 项 | 值 |
| --- | --- |
| 账号 | `demo` |
| 密码 | `demo1234` |

这是**开发态 fixture 账号**，不是生产凭据；仓库内 `fixtures/user.json` 只保存 scrypt 的 `salt` + `hash`，不含明文（`AC-2.5` / `QR-6`）。

修改账号或密码：

```bash
# 1) 重新生成哈希（明文不会写入仓库）
node scripts/hash-password.js '<新密码>' '<新账号>'

# 2) 或临时用环境变量覆盖（无需改文件）
APP_TEST_USER=e2e APP_TEST_PASSWORD='<密码>' npm start
```

E2E 用例同样读取 `APP_TEST_USER` / `APP_TEST_PASSWORD`，未设置时回退到上表默认值。

## 3. 自动化定位契约

断言**只用** `data-testid` 与 `data-state`，文案不参与断言（`QR-3`）。

| `data-testid` | 位置 | 说明 |
| --- | --- | --- |
| `login-username` / `login-password` | 登录页 | 输入框 |
| `login-submit` | 登录页 | 提交按钮 |
| `login-error` | 登录页 | 登录失败提示，默认 `hidden` |
| `home` | 首页根节点 | 携带 `data-state`，取值 `loading` / `empty` / `data` / `error` |
| `loading-state` | 首页 | 仅 `loading` 态存在 |
| `empty-state` | 首页 | **仅 `empty` 态存在** |
| `error-state` | 首页 | 仅 `error` 态存在 |
| `data-list` | 首页 | 列表容器，恒存在 |
| `data-item` | 首页 | 单条数据；空态下数量为 **0** |

不变量：`loading-state`、`empty-state`、`error-state` **至多存在一个**，且与 `data-state` 一一对应。

空状态节点在服务端返回的 HTML 中**不存在**，只由 `GET /api/items` 返回 `200` 且 `items.length === 0` 时由前端创建 —— 因此加载失败只会进入 `error-state`，不会退化成空状态（`QR-1`），未认证用户也拿不到任何受保护 HTML（`QR-7`）。

## 4. 接口契约

| 路由 | 方法 | 鉴权 | 成功 | 失败 |
| --- | --- | --- | --- | --- |
| `/login` | GET | 公开 | 200 HTML | — |
| `/api/auth/login` | POST | 公开 | 200 `{"ok":true}` + `Set-Cookie: sid=…` | 401 `{"error":"invalid_credentials"}`；400 `{"error":"bad_request"}` |
| `/api/auth/logout` | POST | 幂等 | 204 + 清除 Cookie | 204 |
| `/` | GET | 必需 | 200 HTML | 302 `Location: /login`（响应体为空） |
| `/api/items` | GET | 必需 | 200 `{"items":[]}` | 401 `{"error":"unauthenticated"}`；500 `{"error":"load_failed"}` |
| `/healthz` | GET | 公开 | 200 `ok` | — |
| `/assets/app.js`、`/assets/styles.css` | GET | 公开 | 200 | 404 |

请求示例：

```bash
# 登录并保存 Cookie
curl -i -c /tmp/cj.txt -X POST http://127.0.0.1:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"demo","password":"demo1234"}'

# 已认证：空集合
curl -i -b /tmp/cj.txt http://127.0.0.1:3000/api/items
# -> 200 {"items":[]}

# 未认证：401（绝不复用 200 + []）
curl -i http://127.0.0.1:3000/api/items
# -> 401 {"error":"unauthenticated"}

# 故障注入（仅非 production）：用于证明错误态 ≠ 空状态
curl -i -b /tmp/cj.txt 'http://127.0.0.1:3000/api/items?simulate=error'
# -> 500 {"error":"load_failed"}
```

登录会话：Cookie 名 `sid`（32 字节随机 hex），属性为 `HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`。
**故意不加 `Secure`**：本地与 CI 走 HTTP，加 `Secure` 后浏览器不会回传 Cookie，刷新即掉线。
会话保存在进程内存，服务重启后全部失效 —— E2E 每条用例自行登录，不跨重启复用会话。

## 5. 测试

### 5.1 接口 / 契约测试（无需安装依赖）

```bash
npm test        # node --test test/*.test.js
```

覆盖：`AC-2.1`（200 + 空集合，且不为 `null`）、`AC-2.2`（无 Cookie / 伪造 / 过期 → 401 且不含 `items`）、`AC-2.3`（签发可复用 Cookie）、`AC-2.4`（无效凭据 401，未知用户与错误密码响应一致）、`AC-2.5`（fixture 无明文密码）、`QR-1`、`QR-7`、登出幂等、静态资源与 `/healthz`。

### 5.2 端到端测试（真实 Chromium）

```bash
npm install                      # 只为 @playwright/test 这一个开发依赖
npx playwright install chromium  # 首次需要下载浏览器（约 128 MiB）

# 若系统缺少 Chromium 依赖的共享库（ldd 报 not found 且无 root），先执行：
eval "$(bash scripts/prepare-browser-deps.sh --export)"

npm run test:e2e
```

`scripts/prepare-browser-deps.sh` 说明：

- `--check`：只报告缺失的库与将要安装的包，不改动文件系统；
- 默认：从 Debian 镜像取所需的 `.deb`，用 `dpkg -x` 解包到 `./.browser-deps`（**无需 root**），已满足时不重复下载（幂等）；
- `--export`：仅输出 `export LD_LIBRARY_PATH=…`，供 `eval` 使用。

E2E 用例（`e2e/`，1 worker，串行）覆盖：

| 用例 | 覆盖 |
| --- | --- |
| `home-empty-state.spec.js` | `AC-1.1` / `tc-1796951238424809000`、`AC-1.2` / `tc-…-1`、`AC-1.3` / `tc-…-2` |
| `auth-guard.spec.js` | `AC-1.4` / `tc-…-3`（错误密码、直达受保护页、空状态不闪现）、`QR-1` |

Playwright 通过 `webServer` 自行拉起应用（端口 `3210`，可用 `PORT` 覆盖），无需手工起服务；就绪判定走 `/healthz`，不用 `sleep`。

## 6. 范围

实现范围内：登录、登录后默认页、空状态、会话保持、准入拦截、`items` 空集合接口、一键启动。

明确不做：注册、第三方登录、数据增删改、多角色/多租户、分页搜索排序、通知埋点、i18n、生产级安全加固（CSRF / 限流 / 锁定策略）。密码不以明文存储或记录。
