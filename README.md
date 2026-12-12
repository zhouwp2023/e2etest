# WeKnora 知识库构建管理后台

以 Tencent WeKnora 为知识库底座的管理后台，覆盖：

- 连接 WeKnora（地址 + API Key）
- 知识库创建与列表
- 文档上传（文件 / URL / 手工 Markdown）
- 解析进度追踪
- 文档初步分析（分块、摘要、异常）
- 人工审核（通过 / 退回 / 备注）
- 确认入库与审计记录

## 开发约定

- Node.js >= 20，优先使用平台内置模块，避免不必要的依赖
- 真实 WeKnora REST API adapter + 无实例可运行的 mock adapter
- 中文界面，桌面优先，适配窄屏
- 提供一键启动、README、自动化测试
- 所有业务代码、测试与文档提交到本分支

## 本地启动

见实现完成后的 `README.md` 与 `package.json`。
