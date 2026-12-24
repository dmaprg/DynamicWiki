# DynamicWiki

[ADO Wiki 演示目录与创建脚本（9 / 19 个分区）](docs/STATIC-WIKI.md) · 独立演示工具，不启用应用内回写。

**第一次了解产品：[从一页会过期的 Wiki 到项目记忆](docs/PRODUCT-VISION.md)** · 原始构想、关键讨论、使用场景和产品取舍。

**接手开发从这里开始：[项目进度、任务清单与 AI 交接](PROGRESS.md)** · 包含新环境复现步骤、已验证范围、遗留问题和下一项任务。

持续更新的软件项目知识库。把需求、代码、构建、部署和文档连起来，让团队既能查到“为什么这样改”，也能判断“这个改动是否已经交付”。

**状态：M3.1 核心搜索 · 0.2.0-preview.15。** 支持自动恢复连接、交互式同步、部分结果浏览、失败重试、定时导入、Wiki 模板预览和 Entra 手动发布。默认不在后台访问 ADO、不发布；[后台读取与受管发布](docs/DEPLOYMENT.md#living-wiki)需分别审批。仅限可信单用户设备，真实组织和多用户权限尚未验收。其他 Wiki 默认只链接；MCT Overview 暂存复制仍待实测核对，MCT 禁止写入。下图是目标架构，AI 尚未实现。

**[核心搜索](docs/DEPLOYMENT.md#search-check)：** 完整同步后打开 **Synchronization → Search synced records**，按 ID、标题或路径搜索当前选择。可勾选 **Exact ID only**，或按资源、类型和 UTC 日期过滤。日期过滤不包含无时间戳的记录。每次查询重新核验所选资源；结果提供来源链接及导入版本，不含文件或 Wiki 正文。

发布进度按实际处理页数显示，未变化的页面也计入总数。模板使用仓库名称作为目录；已有受管 ID 目录在 `Compare Changes` 单独确认后整体移动，保留子页。

**发布范围：** 手动预览的项目资源清单及仓库变化可包含未选择的资源名称；发布前请核对目标读者。手动发布会创建缺失页，按完整路径替换确认过的同名页（包括人工编辑），保留其他页面。详细活动仍限已选来源。`Settings` 可设置瓶颈天数（默认 14 天）。根页提供项目入口，回环地址仅适用于运行应用的电脑。下方演示脚本的页数不等于实际动态生成的页数。

**升级提示：** 原默认团队看板选择已归档，历史保留。请重新发现，确认项目级工作项类型后点 `Save Selection → Sync Now`。涉及原看板的定时任务须重新批准。本机密码最少 4 个字符，建议使用更长的独立密码。

**离线试用：** 创建本地项目，选择 `Connections → Offline sample → Load sample → Discover resources`，勾选四类资源后点击 `Save Selection`。稍后点击 `Refresh Status`，展开 `Markdown preview`。示例不访问 Azure。旧 ZIP 不会随 Git 更新。

**真实来源：** 在运行应用的机器上登录 Azure CLI，选择 `Microsoft Entra ID → Test connection`，核对身份与项目后发现资源并保存。`Refresh Status` 确认准备完成，再点 `Sync Now`，默认使用已验证账户只读同步一次。`Projects` 显示该身份可见的选择、同步时间和异常，`System status` 显示实例诊断。详见[操作与升级](docs/DEPLOYMENT.md)。

**查看与发布：** `Synchronization` 可按资源和操作查看记录、错误及重试结果。打开 `Wiki` 自动生成本地预览，可选择 9 或 19 节模板。选择目标项目和 Wiki、确认专属根路径（默认 `/DynamicWiki-MCT-Live`），比较修改并核实读者权限。生成引用时排除整个目标 Wiki；其他已选并同步的 Wiki 按页面或目录名称匹配主题，未匹配的链接归入 References。`Publish Now` 用当前 Entra 账户写入，不要求后台 PAT；是否允许写入由 ADO 决定。部分同步只允许预览。

**访问边界：** 原生 ADO Wiki 提供无需 Web App 在线即可阅读的已发布文档。Web App 面向团队的交互查询与管理；当前只有本机管理员入口，显示名不是登录凭据，按 ADO 组授权普通用户尚未实现。不要共享启动链接。

## 创建 ADO Wiki 演示目录

默认目标：[bardydx / Devops](https://dev.azure.com/bardydx/Devops) → **Overview → Wiki**。在仓库根目录用 PowerShell 操作。

1. 预览：运行 `.\scripts\New-WikiMvp.ps1` 或 `.\scripts\New-WikiFull.ps1`，确认目标和目录。预览不会访问 Azure。
2. 登录：安装 Azure CLI，运行 `az login --allow-no-subscriptions`，使用有 Wiki 写入权限的账号。

### 步骤 3：创建 MVP 版（9 个分区，36 页）

```powershell
.\scripts\New-WikiMvp.ps1 -Apply -CreateWiki
```

### 步骤 4：创建完整版（19 个分区，298 页）

```powershell
.\scripts\New-WikiFull.ps1 -Apply -CreateWiki
```

步骤 3 和 4 可独立执行，也可并存。`-Apply` 写入页面，`-CreateWiki` 允许在项目 Wiki 不存在时创建它（需要创建权限）。重新运行对应命令可将一级编号分区按 01–09 或 01–19 升序排列，不改写已有页面内容。详见[演示说明](docs/STATIC-WIKI.md)。

## 快速开始

解压对应的 x64 ZIP 到可写的本地目录，进入该目录运行 `.\dynamicwiki.cmd start`（Windows）或 `./dynamicwiki start`（Linux）。首次启动或从旧版本升级时，用终端的私有链接设置本机密码。以后可直接打开 [DynamicWiki](http://127.0.0.1:8080/) 登录。同一浏览器配置的标签页共享登录，其他浏览器单独登录。保持终端运行，在另一终端执行 `status`、`doctor` 或 `stop`。详见[本机操作说明](docs/DEPLOYMENT.md)。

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
