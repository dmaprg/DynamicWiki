# DynamicWiki

**第一次了解产品：[从一页会过期的 Wiki 到项目记忆](docs/PRODUCT-VISION.md)** · 原始构想、关键讨论、使用场景和产品取舍。

**接手开发从这里开始：[项目进度、任务清单与 AI 交接](PROGRESS.md)** · 包含新环境复现步骤、已验证范围、遗留问题和下一项任务。

持续更新的软件项目知识库。把需求、代码、构建、部署和文档连起来，让团队既能查到“为什么这样改”，也能判断“这个改动是否已经交付”。

**状态：0.2.0-preview.2 · M2.4–M2.5 本机预览版。** 可将仓库、默认团队看板、流水线和 Wiki 绑定到本地项目，Worker 分批记录所选资源的名称版本和进度。仅供受信任的单用户设备试用，真实 Azure DevOps Services 组织联调待完成。以下图示是目标架构；尚未同步提交、工单或文档正文，尚未提供搜索、发布 Wiki 或接入 AI。

**试用新页面：** 创建本地项目，选择 `Connections → Offline sample → Load sample → Discover resources`，勾选后点击 `Save bindings`。稍后点 `Reload saved selection` 检查任务完成情况。换机连接真实组织请看 [Entra ID / PAT 操作与验收](docs/DEPLOYMENT.md)。旧 ZIP 不会随 Git 更新，需使用新版 ZIP 或重新构建源码。

## 快速开始

解压对应的 x64 ZIP 到可写的本地目录，进入该目录运行 `.\dynamicwiki.cmd start`（Windows）或 `./dynamicwiki start`（Linux）。打开终端打印的**完整私有链接**，填写管理员显示名和首个项目名称。保持终端运行，在另一终端执行 `status`、`doctor` 或 `stop`。详见[本机操作说明](docs/DEPLOYMENT.md)。

源码开发使用 Node.js 24 LTS（24.13+）及 pnpm 10.30.3；安装包用户不需要这些工具。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

- `pnpm cli status`、`pnpm cli doctor`、`pnpm cli stop`：管理开发实例。默认数据保存在仓库下的 `.dynamicwiki`。
- `pnpm test`：先类型检查和构建，再运行集成测试。指定 `DW_BROWSER` 为本机 Edge 或 Chromium 可执行文件路径可启用浏览器用例。
- `pnpm run package`：生成 `release` 下的 Windows 和 Linux ZIP 与 SHA-256 校验文件。构建需要安装两个目标平台的可选运行时依赖。
- `python tests/portable.py`：在对应系统用 Python 3.10+ 验证本平台 ZIP，使用临时目录，不使用系统 Node.js。Python 仅用于此打包测试。

首个集成平台是 Azure DevOps（ADO）。原生 Wiki 承载自动维护的文档和报告；独立 Web 应用及 ADO Extension 提供交互查询、关联探索和可选 AI 问答。三者共享同一套证据和权限规则。

```mermaid
flowchart LR
    A[Boards / Repos / Pipelines / Wiki] --> B[连接器与增量同步]
    B --> C[项目知识与关联证据]
    C --> D[搜索与统计]
    C --> E[受控发布]
    D --> F[Web / ADO Extension]
    E --> G[原生 Wiki]
    D --> H[可选 AI 问答]
```

## 阅读导航

| 目的 | 文档 |
| --- | --- |
| 了解用户、产品边界与取舍 | [产品定义](docs/PRODUCT.md) · [设计原则](docs/DESIGN-PRINCIPLES.md) |
| 确定开发范围和完成标准 | [需求与验收](docs/REQUIREMENTS.md) · [交付路线](docs/ROADMAP.md) |
| 理解运行方式和技术选择 | [系统架构](docs/ARCHITECTURE.md) · [技术选型](docs/TECHNOLOGY-STACK.md) |
| 接入数据源并解释业务关系 | [领域模型](docs/DOMAIN-MODEL.md) · [连接器](docs/CONNECTOR-ARCHITECTURE.md) · [知识模型](docs/KNOWLEDGE-MODEL.md) |
| 设计使用和运维体验 | [界面与交互](docs/UI-UX-DESIGN.md) · [安装、升级与恢复](docs/DEPLOYMENT.md) |

第一阶段目标：在没有预装 Node.js、数据库服务器、Docker、云账号或 AI 订阅的 Windows / Linux 机器上，解压对应 ZIP 即可启动 SQLite 内置模式。连接外部项目仍需相应的网络与访问授权。
