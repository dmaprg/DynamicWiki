# DynamicWiki

持续更新的软件项目知识库。把需求、代码、构建、部署和文档连起来，让团队既能查到“为什么这样改”，也能判断“这个改动是否已经交付”。

**状态：产品与架构设计基线 0.1 · 2026-12-15。** 当前仓库提供设计文档，尚无可运行程序、安装包或已上线的连接器。文中的界面、命令和验收用例描述目标行为。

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
