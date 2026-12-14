# 健康检查说明（`GET /healthz`）

本文档说明服务就绪探针 `GET /healthz` 的契约与本地可用性验证方法。
契约以 `src/server.js` 与 `test/api.test.js` 的实现为准。

## 端点契约

| 项 | 值 |
| --- | --- |
| 方法与路径 | `GET /healthz` |
| 鉴权 | 公开端点，无需登录 / Cookie / 令牌 |
| 成功响应 | HTTP `200`，`Content-Type: text/plain; charset=utf-8`，响应体 `ok` |
| 默认地址 | `http://127.0.0.1:3000/healthz`（`PORT` / `HOST` 覆盖监听地址时相应替换） |

`/healthz` 不返回 JSON、不做鉴权，也不代表业务数据可用性；它只表示进程在线且能响应 HTTP 请求。

## 本地验证步骤

```bash
# 终端 1：启动服务
npm start
# 或：node src/server.js

# 终端 2：调用探针
curl -i http://127.0.0.1:3000/healthz
```

期望输出（首行为状态行，空行后是正文 `ok`）：

```
HTTP/1.1 200 OK
Content-Type: text/plain; charset=utf-8
Content-Length: 2
...
```

如需换端口（例如与 E2E 默认端口一致）：

```bash
PORT=3210 npm start
# 另开终端
curl -i http://127.0.0.1:3210/healthz
```

## 与自动化测试的关系

- 接口 / 契约测试：`npm test`（`node --test test/*.test.js`，无需先 `npm install`）中的 `static assets and healthz are served` 已断言 `/healthz` 返回 `200` 且响应体为 `ok`。
- 端到端测试：`playwright.config.js` 的 `webServer` 以 `${baseURL}/healthz` 作为就绪判定（默认端口 `3210`，可用 `PORT` 覆盖），因此启动等待不需要 `sleep`。
