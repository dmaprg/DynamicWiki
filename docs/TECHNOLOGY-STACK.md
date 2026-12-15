# 技术选型

[返回首页](../README.md) · [系统架构](ARCHITECTURE.md)

## 已确认的方向

| 层 | 选择 | 原因及约束 |
| --- | --- | --- |
| 主要语言 | TypeScript、Node.js LTS | API、Worker、CLI 及前端共用契约；发行包携带运行时 |
| 应用 | NestJS、独立 Node.js Worker | 将 HTTP 生命周期与长时间同步分离；操作系统服务只是可选宿主 |
| 前端 | React、TypeScript、Vite | 独立 Web 与扩展复用组件；ADO SDK 仅用于宿主适配 |
| 首期存储 | SQLite、FTS5、持久化任务表 | 无外部数据库服务；索引可重建，权限与历史不可丢失 |
| 企业存储 | PostgreSQL；按需 pgvector | 企业版前交付存储适配、迁移与核对工具；向量扩展不是运行前提 |
| 工程组织 | pnpm workspace、模块化单体 | 统一构建和发布；开发者工具不进入用户安装前置条件 |
| 可选计算 | Python | 复杂统计、预测或本地模型有明确需求时通过版本化任务契约接入，不随核心启动 |

## 候选组件与验证条件

| 候选 | 采用前要验证 |
| --- | --- |
| Drizzle ORM | SQLite 与 PostgreSQL 的事务、迁移、时间与外键行为；允许适配器使用方言 SQL |
| Tailwind CSS、Radix UI、shadcn/ui、Lucide | 统一设计变量、键盘导航、扩展宿主主题和许可要求 |
| TanStack Query / Table、ECharts、Cytoscape.js 或 React Flow | 大列表分页、图表下钻、局部图展开、键盘等价视图 |
| Vitest、Playwright | 契约测试、两种宿主的关键路径及 ZIP 启动冒烟检查 |
| SQLite 驱动与分词器 | 在发行包内离线加载原生依赖；验证中文短词、英文标识、混合工单号与精确检索，不假定 FTS5 默认分词足够 |
| PostgreSQL 任务实现 | 租约、重试、幂等与现有契约一致；不在业务层直接依赖 pg-boss |

发布前锁定受支持版本、检查再分发许可及平台兼容性。初期不要求 Redis、消息代理、图数据库、独立搜索服务或容器编排。

## AI 接入矩阵

| 模式 | 用户体验 | 接入条件 |
| --- | --- | --- |
| 关闭（默认） | 直接使用全文、关联、指标和模板报告 | 无网络模型调用，不要求订阅或向量索引 |
| 自带 API | 选择 Azure OpenAI、OpenAI 或经验证的兼容服务，填写服务地址、模型或部署名、API 凭据 | 受管理员允许范围约束；按提供方验证版本、认证方式、上下文和能力 |
| GitHub Copilot 订阅 | 用户通过官方支持的流程以本人身份授权，界面显示可用能力与限制 | 条件性目标；验证 SDK、运行时、订阅资格、组织策略、调用配额、分发条款及应用场景后再开放 |
| 企业内部模型 | 选择内部批准的推理端点 | 验证协议、数据处理边界和可用模型；不依赖公共云 |

Copilot 订阅不是通用 API 密钥，也不等同于 Azure OpenAI 额度。不得通过共享个人登录为整个实例提供推理。授权过期时提示重新授权，不自动改用其他付费服务。个人配置按用户隔离，凭据保存到受保护的存储，普通配置只保存引用，不在日志、导出或界面回显。

接入评审以当时的[官方 Copilot SDK](https://github.com/microsoft/copilot-sdk) 和 [GitHub Copilot 计划](https://docs.github.com/en/copilot/get-started/plans)为准；分别验证交互、后台执行和嵌入式分发，未获支持的模式保持关闭。
