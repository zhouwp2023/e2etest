# 真实 WeKnora Docker 实例验收

本文记录如何用官方 WeKnora Docker 镜像跑通真实实例，再由本管理后台通过 API Key 完成
「建库 → 上传 → 解析 → 分析 → 审核 → 确认入库」。

## 1. 启动 WeKnora

使用与镜像匹配的 compose 版本（本验收使用 `v0.9.1`，不要用更新分支的 compose 搭配旧镜像）：

```bash
git clone --depth 1 --branch v0.9.1 https://github.com/Tencent/WeKnora.git
cd WeKnora
cp .env.example .env
# 至少设置：
#   APP_PORT=18081
#   FRONTEND_PORT=18080
#   DB_PASSWORD / REDIS_PASSWORD
#   SYSTEM_AES_KEY=$(openssl rand -hex 32)
docker compose --env-file .env up -d postgres redis docreader app frontend
```

- WeKnora UI：`http://127.0.0.1:18080`
- WeKnora API：`http://127.0.0.1:18081`
- 健康检查：`curl http://127.0.0.1:18081/health`

## 2. 创建账号和 API Key

首次部署建议先注册第一个账号，再用该账号创建空间级 API Key：

```bash
BASE=http://127.0.0.1:18081/api/v1
curl -X POST $BASE/auth/register -H 'Content-Type: application/json' \
  -d '{"username":"admin","email":"admin@example.com","password":"change-me-123"}'

LOGIN=$(curl -s -X POST $BASE/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"change-me-123"}')
TOKEN=$(printf '%s' "$LOGIN" | jq -r .token)
TENANT=$(printf '%s' "$LOGIN" | jq -r .active_tenant.id)

curl -X POST "$BASE/tenants/$TENANT/api-keys" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"loopforge-e2e","full_access":true}'
```

API Key 只放在服务端环境变量或本管理后台的 `config.json` 中，不要提交到 Git。

## 3. 先初始化知识库模型

真实 WeKnora 的知识库必须有 LLM/Embedding 模型后才会解析文档。当前管理后台
**不管理 WeKnora 模型**，需要先在 WeKnora 控制台或初始化 API 完成：

```bash
KB=<知识库 ID>
curl -X POST "$BASE/initialization/initialize/$KB" \
  -H "X-API-Key: $WEKNORA_API_KEY" -H 'Content-Type: application/json' \
  -d '{
    "llm":{"source":"remote","modelName":"<chat-model>","baseUrl":"<openai-compatible>/v1","apiKey":"<key>"},
    "embedding":{"source":"remote","modelName":"<embedding-model>","baseUrl":"<openai-compatible>/v1","apiKey":"<key>","dimension":1024},
    "rerank":{"enabled":false},
    "multimodal":{"enabled":false},
    "questionGeneration":{"enabled":false}
  }'
```

做真实入库时，目标库必须与源库绑定**同一个 embedding 模型**，否则 move-targets 不会返回目标库。

## 4. 启动管理后台（真实模式）

```bash
WEKNORA_MODE=real \
WEKNORA_ENDPOINT=http://127.0.0.1:18081 \
WEKNORA_API_KEY=sk-... \
WEKNORA_AUTH_MODE=apiKey \
WEKNORA_DATA_DIR=/tmp/weknora-admin-real-data \
PORT=3413 \
node src/server.js
```

需要模型服务从容器访问宿主机时，在 WeKnora `.env` 中加白名单并重启 app：

```dotenv
SSRF_WHITELIST_EXTRA=host.docker.internal
```

## 5. 验收顺序

1. `#/connect` 点「测试连接」：syntax / network / tls / http / auth / scope / capability 七项通过；
2. 建隔离库和正式库，在隔离库设置正式库为「入库目标」；
3. 上传 Markdown 或文件，轮询到「待审核」，分块和覆盖率可读；
4. 审核通过，再由 Admin「确认入库」；
5. 文档状态到「已入库」，正式库远端数量增加。

本轮实测结果（2026-12-13）：

- Docker `v0.9.1` 实例健康，API Key 鉴权、能力探测全部通过；
- 真实建库、multipart 上传、文档解析、1 个分块、100% 覆盖率；
- 审核通过、move 任务 `completed`、文档 `confirmed`；
- 两个真实文档均完成入库；
- 模型侧使用 OpenAI-compatible 本地测试模型（仅验证链路，不代表模型质量），生产环境替换为真实模型即可。
