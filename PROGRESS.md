# DynamicWiki — 项目进度与开发交接

最后更新：2026-12-23 · 开发分支 `dev` · M2 进行中 · 最近标签 `M2.5_Bindings_and_Jobs` · 应用版本 `0.2.0-preview.14`（本机预览）

preview.14：支持手动将 MCT Overview 正文按主题复制到 Devops 暂存区，保留附件来源、保护目标人工修改。MCT 禁止写入。43 项离线测试通过，包括 Edge 审核流程。本地索引的 50 个路径已用模拟正文验证两套模板；真实 ADO 发布待用户验收。

**接手结论：M2.6–M2.8 已有离线验证的本机预览实现，不等于真实环境验收。** 下一步先用模拟来源验证大项目分页、历史范围和读者撤权策略。仅允许离线测试；未经另行授权不要连接真实 ADO、启用后台身份或写入 Wiki。见[试用说明](docs/DEPLOYMENT.md#living-wiki)。

## 1. 五分钟了解全局

DynamicWiki 把需求、PR、提交、构建、制品、部署和文档连成可核验的证据链。典型问题是“这个需求已经上线了吗？”构建成功不等于生产部署，缺少证据时必须回答“未确认”。经理用它定位瓶颈，开发和 QA 用它追溯变更；不取代 Board，也不按提交数量评价个人。

| 已定方向 | 落地约束 |
| --- | --- |
| ADO 优先，核心不绑定平台 | 一个逻辑项目可以选择多个来源。Git、工单、流水线、文档、发布和权限分别建模，未来可组合 GitHub、Bitbucket、Jira、Confluence 等。 |
| 原生 Wiki 与扩展并存 | Wiki 承载受管文档、报告及发布说明；独立 Web 和 ADO Extension 共用交互查询、图表与关联探索。默认只读，M2.8 单独授权受管发布。 |
| 自托管；Cloud / Docker / AI Optional | 无云、无容器、无模型仍可运行核心功能。Node.js + TypeScript 为主；复杂计算按需接 Python，不增加必装服务。 |
| 先简单部署，再扩展 | Windows / Linux x64 自包含 ZIP、统一 CLI、SQLite。企业版前必须有 PostgreSQL 和可核对的迁移工具。暂不做公司 Workspace，保留部门分组空间。 |
| 专业、简洁、信息密集 | 独立品牌，区分未知、无权限、无数据、部分同步；展示来源与时间，可从指标下钻。 |
| 权限和人工控制 | 本地授权与上游可见范围取交集。未经确认不覆盖人工内容。模型不是业务事实来源，未经许可不向外发送项目数据。 |

**资料分工：** 本文件记录进度和下一步；[产品定义](docs/PRODUCT.md)、[设计原则](docs/DESIGN-PRINCIPLES.md)说明为什么做；[路线图](docs/ROADMAP.md)、[R01–R15 验收条件](docs/REQUIREMENTS.md)说明做到什么程度。查看[架构](docs/ARCHITECTURE.md)、[技术选型](docs/TECHNOLOGY-STACK.md)、[领域模型](docs/DOMAIN-MODEL.md)理解模块边界。目标设计与运行行为有差异时，先用测试复现，再更新相应文档。

## 2. 在新机器上恢复工作

使用 Git、Node.js 24 LTS（24.13 以上、低于 25）和 pnpm 10.30.3。无需全局安装 TypeScript。首次安装需访问 npm 仓库；不要跳过可选依赖，否则缺少跨平台打包运行时。

```text
git clone --branch dev https://github.com/dmaprg/DynamicWiki.git
cd DynamicWiki
git status -sb
git log -1 --oneline
pnpm install --frozen-lockfile
pnpm test
pnpm start
```

- 已有工作树先查看本地修改，勿覆盖。开发基于最新 `dev`；仅重现首个里程碑时用 `git switch --detach M1_Foundation`，不要在分离 HEAD 上继续正常开发。
- Windows 若 PowerShell 禁止运行脚本，可用 `pnpm.cmd`；没有全局 pnpm 可将 `pnpm` 换为 `npx.cmd -y pnpm@10.30.3`。无需改变系统执行策略。
- `pnpm test` 会先做类型检查和构建。单独构建用 `pnpm build`。`pnpm start` 启动**上一次构建**，源码修改后要重新构建。第二个终端在相同目录运行 `pnpm cli status`、`pnpm cli doctor`、`pnpm cli stop`。
- 首次设置或重置密码用启动终端的完整私有链接，日常直接打开 `http://127.0.0.1:8080/` 登录。显示名不是密码；链接赋予本次运行的管理员权限。不要将链接、凭据或数据库写入 Git、日志、截图或 Agent 提示词。
- 默认回环端口 8080，`DYNAMICWIKI_PORT` 可改。开发数据默认位于 `.dynamicwiki`，ZIP 默认位于解压目录的 `data`，可用 `DYNAMICWIKI_HOME` 指定同一绝对路径。Git 克隆不带本地数据。换机需先停机备份，恢复到空目录，见[部署手册](docs/DEPLOYMENT.md)。
- `pnpm run package` 在 `release` 生成两个 ZIP 和校验文件。编译产物、依赖和运行数据不入库。运行发行包无需 Python、Node.js 或外部数据库。

## 3. 当前代码地图

| 入口 | 当前行为与扩展点 |
| --- | --- |
| [工程脚本](package.json)、[工作区](pnpm-workspace.yaml)、[编译配置](tsconfig.json) | pnpm 管理应用和独立打包依赖；锁文件随代码提交。 |
| [启动器](apps/server/src/cli.ts) | 解析目录与端口、SQLite 独占锁、启动 API 与 Worker、本机 IPC 管理、停机备份恢复。已有 `start/status/stop/doctor/version/backup/restore`。 |
| [API](apps/server/src/api.ts)、[共享类型](apps/shared.ts) | NestJS 提供 `GET /api/overview`、`POST /api/setup`、`POST /api/projects`。当前仅本机管理员，无团队身份或上游权限验证。 |
| [存储](apps/server/src/storage.ts) | `node:sqlite`，schema 10：新增报告阈值与资源可见性记录。迁移按顺序追加，不能改写已有版本。 |
| [导入](apps/server/src/imports.ts)、[同步](apps/server/src/sync.ts)、[模板与发布](apps/server/src/living-wiki.ts) | 按已保存选择同步，自动轮询、事件提示和手动触发；离线样例与真实身份隔离。源 Wiki 仅作链接。 |
| [只读连接器](apps/server/src/connectors.ts) | 按能力读取绑定资源，校验页范围、区分错误并附加稳定来源身份。模拟实现仅在测试中。 |
| [ADO 发现](apps/server/src/ado.ts)、[Connections 页面](apps/web/src/connections.tsx) | 只读试连、发现与一次性同步，跨页面保留选择。Projects 按身份核验来源；System status 显示本机诊断。独立离线示例；PAT 从启动环境读取，Entra 使用 Azure CLI。 |
| [绑定](apps/server/src/bindings.ts)、[任务](apps/server/src/jobs.ts)、[后台进程](apps/server/src/worker.ts) | 按账号和项目核验、保存、入队；子进程发送心跳、处理本地资源名称版本，持久化断点和进度。 |
| [Web](apps/web/src/main.tsx)、[样式](apps/web/src/style.css) | React、Vite、Lucide 和 CSS；本地向导、项目列表、新增项目、System status。完整[界面设计](docs/UI-UX-DESIGN.md)尚未落地。 |
| [构建](scripts/build.mjs)、[打包](scripts/package.mjs)、[运行时清单](packaging/package.json) | esbuild 打包服务端，Vite 构建前端。两套运行时依赖隔离，避免覆盖开发命令的 Node。Windows 使用 `.cmd` 启动器，Linux 使用 shell。 |

## 4. 任务台账

标记：`[x]` 已有实现且通过所列验证；`[~]` 仅部分完成；`[ ]` 未开始。编号保持稳定，阶段验收以需求文档为准。

### M1 — 本地基础（R01、R02）

- [x] M1.1 工程、构建、启动和停止；API 与独立 Worker 可运行，重复启动和端口冲突明确失败。
- [x] M1.2 SQLite 初始化、项目持久化、旧版快照和事务迁移、拒绝未来版本、离线备份与恢复。
- [x] M1.3 本地管理员、首个项目向导、项目列表及状态页；浏览器流程已测。
- [x] M1.4 Windows 与 Linux x64 ZIP、SHA-256、依赖声明、无系统 Node 路径的启动验证。
- [~] M1.5 正式发行证据：当前只在 Windows 与 WSL Ubuntu 验证，不能等同于独立干净主机矩阵。仍需实机离线复核、签名与再分发许可审查。不是开始 M2 模拟测试的阻塞项。

### M2 — ADO 接入与 Living Wiki 预览

先读[连接器与同步设计](docs/CONNECTOR-ARCHITECTURE.md)。建议按下列依赖拆成独立可验证的提交；任务编号不是已经存在的模块。

| 状态 / ID | 前置 | 任务与完成证据 |
| --- | --- | --- |
| [x] M2.1 | M1 | 定义连接、能力、项目资源绑定、来源标识、分页结果和错误分类。用模拟提供方验证 Git 和 Board 可独立替换，空页、未授权、不支持及限流不混淆。R03、R08 前置。 |
| [x] M2.2 | M2.1 | 增加连接与绑定的 SQLite 迁移、存储契约和项目范围查询；测试既有 M1 数据升级、重启和跨项目隔离。仅保存凭据引用。R03 前置。 |
| [x] M2.3 | M2.1 | ADO Services 只读试连、身份核对、资源发现和错误提示已实现。真实组织联调另列；不代表 R03、R05 全部通过。 |
| [ ] M2.3 验收 | 可访问 ADO 的设备 | 分别验证 Azure CLI / PAT、身份及项目、资源组权限、空列表与失败提示。不要在交接记录中保存访问链接或凭据。 |
| [x] M2.4 | M2.2、M2.3 | 四类绑定、项目范围核验、未选资源拒绝、身份变化、撤权与未知权限的模拟测试。R03、R05 前置，不等同于搜索权限验收。 |
| [x] M2.5 | M2.2 | 元数据持久任务、租约、重试、检查点和进度。对象、版本、后续工作和检查点同事务提交；测试重启和重放。R04 前置。 |
| [~] M2.6 | M2.4、M2.5 | 已实现提交、PR、文件路径、项目级工作项类型与修订、Wiki 链接、流水线定义和运行历史。模拟验证跨页重启、去重及覆盖时间。待核对真实项目类型、大清单和历史窗口。 |
| [~] M2.7 | M2.6 | 已实现重叠轮询、全量对账、事件提示去重、退避与失权暂停。缺失只移出当前覆盖，不判为删除。真实事件投递、多用户授权和确定删除仍待验收。 |
| [~] M2.8 | M2.6、M2.7 | 已实现资源、仓库概况/结构/变化、流水线索引、看板和 Wiki 链接模板，手动及定时刷新，独立发布身份、版本保护和超时核对。读者范围仅管理员确认；自动 ACL 验证和真实联调待完成。 |
| [~] M2.9 | M2.6 | 分项进度、部分预览、记录分页、错误定位、重试、资源批量选择与摘要。待真实大项目验收。 |
| [~] M2.10 | M2.8 | 两套目录、Markdown 对比、当前 Entra 身份按选择发布、历史。待真实 Wiki 联调及后续 ADO 组限制。 |
| [~] M2.11 | M2.7 | 网页配置单组定时同步与独立发布，凭据仍由启动环境提供。待真实后台身份验收。 |

**待决事项与阻塞点：** 仅面向可信单用户设备。后台读取与受管发布使用不同的管理员配置身份，均不得借用交互身份。实际接入前需审批历史范围、受众、网络和专用目标目录。不以同步身份代替用户权限，不依赖入站地址，不引入 AI。

### M3–M5 与企业版

- [ ] M3.1（R06）实现 FTS5 和标识精确查询。先验证中文短词、英文代码符号、混合工单号和权限过滤，再决定分词器。
- [ ] M3.2（R07）按[知识模型](docs/KNOWLEDGE-MODEL.md)建立实体版本、关系证据、人工确认、时间轴和交付判定；覆盖缺证据、回滚和同号跨源对象。
- [ ] M3.3（R08）用分离的 Git 与 Board 做完整契约测试，替换连接器后不改业务查询和图表。
- [ ] M3.4 可选 AI 辅助草稿：先明确模型、允许读取的仓库文件与外发边界，再从获准的 README、构建配置和项目证据提取可核验步骤，建议目标章节并逐条引用文件、版本或链接。目标 Wiki 排除，其他 Wiki 只链接，不复制正文。无证据时留空；人工审核、修改或拒绝后再决定是否发布，模型不得自行写入。
- [ ] M4.1（R09）实现 Sprint 范围与瓶颈、代码变化、PR 等待、构建与部署指标。按验收样例核对分母、时区、下钻和未知值。
- [ ] M4.2（R10）受管 Wiki 发布概况、技术索引、周报和 Release Notes；核验读者权限、版本冲突、幂等与回写循环。
- [ ] M4.3（R11）独立 Web 和 ADO Extension 复用交互视图，验证宿主、身份、窄屏、键盘、本地化及主题。
- [ ] M5.1（R12）可选用户 API、检索问答与来源引用；验证授权、预算、模型不可用、关闭 AI 和不允许外发的场景。
- [~] M5.2（R13）已有单库离线备份与迁移样例。待实现完整配置和文件快照、服务注册、离线应用升级、失败回退、签名与双系统恢复演练。
- [ ] 企业版前（R14）PostgreSQL 适配器、同套存储契约测试、SQLite 迁移预检与核对、回退和容量验证。
- [ ] 条件接入（R15）GitHub Copilot 个人订阅只走官方支持的授权路径。核实订阅、组织策略、后台使用及分发条件；不把个人订阅当通用 API 密钥，不阻塞主线。

**未排期：** 其他厂商连接器、部门分组、更多安装渠道、可选 Python 预测分析、代码结构与文档漂移分析、决策史、影响分析和知识缺口提示。先验证需求，不提前创建空模块。

## 5. 验证记录与复现

2026-12-23，preview.13：41 项离线测试通过，包括发布进度、受管仓库目录迁移审批、名称冲突和保留人工子页。真实 ADO 迁移待验收。

2026-12-23，preview.12：40 项离线测试通过，包括整个目标 Wiki 排除、双模板链接归类、资源名称和同步进度。未向真实 ADO 发布。

2026-12-21，preview.10：40 项离线测试通过，包括项目入口、报告阈值、状态转换、资源可见性与同级页升序。实际 ADO 排序待验收。未向真实 ADO 发布。

2026-12-21，preview.8：类型检查、构建和 37 项离线测试通过。Edge 验证刷新恢复选择、单目标自动选择、多 Wiki 切换及修改根页后重新比较。未向真实 ADO 发布。

2026-12-21，preview.7：类型检查、构建和 37 项离线测试通过，包括本机密码、Edge 多标签登录、资源默认选择与同步更新、看板归档、项目级 WIQL 分页和空结果。未连接真实 ADO 或写入 Wiki。

2026-12-18，preview.5：类型检查和构建通过，28 项测试通过（含旧 404 检查点恢复、部分同步、重试、模拟 Entra 发布与拒绝、定时配置）。沙箱拒绝回环连接，3 项本地 HTTP 测试与浏览器流程待复测。两套 ZIP 校验通过，Windows 启动器版本已核验。未连接真实 ADO、未写入 Wiki、未运行 Linux。

2026-12-18，preview.4：类型检查、构建和 28/28 离线测试通过。Edge 验证切页、身份、项目记忆及状态；模拟 Entra 验证一次性读取、身份变化中止、停用与恢复历史。两个 x64 ZIP 校验通过，Windows 解压后确认启动器版本。Linux 未运行；未连接真实 ADO 或发布页面。

2026-12-16，M2.6–M2.8：设置 `DW_BROWSER` 后 `pnpm test` 通过类型检查、构建、26/26 测试（含 Edge、[模拟同步与发布](tests/sync.test.mjs)）。`pnpm run package` 生成两个 x64 ZIP，校验均通过。Windows 解压后独立启动，四类示例各选一项，验证七页预览及停机。Linux 未运行，未访问真实 ADO 或发布页面。本地发行包不入库。

2026-12-15，M2.4–M2.5：构建及 19/19 测试通过，含 Edge 保存和重新加载、[权限与任务故障演练](tests/bindings.test.mjs)。Windows 和 WSL Ubuntu 的 preview.2 ZIP 均通过四类选择、Worker 完成与重启恢复测试。未访问真实组织。

2026-12-15，M2.3：类型检查及构建通过，含 Edge 和[模拟 ADO 响应](tests/ado.test.mjs)的 15 项测试均通过。Windows x64、WSL Ubuntu x64 两套 ZIP 通过便携测试（含离线示例发现）。未使用真实账户或访问真实组织；`release` 产物不随 Git 推送。

2026-12-15，M2.1–M2.2：指定 Edge 后运行 `pnpm test`，类型检查、构建及 11/11 用例通过。新增[模拟连接器测试](tests/connectors.test.mjs)和[旧库恢复、重启隔离与引用字段检查](tests/foundation.test.mjs)。未接入真实 ADO，未重新发布或验证双平台 ZIP；以下发行包记录仅适用于 M1。

2026-12-15，M1 预览版：

| 检查 | 复现方式与结果 |
| --- | --- |
| 类型、构建、集成和 UI | 设置 `DW_BROWSER` 为本机 Edge 或 Chromium 可执行文件的绝对路径后执行 `pnpm test`，4/4 通过。未设置会跳过浏览器测试，不能据此宣称 UI 已验证。见[集成测试](tests/foundation.test.mjs)。 |
| 打包 | `pnpm run package` 通过。SHA-256 只能校验文件内容，不代表发行签名。 |
| Windows 与 Ubuntu | 在仓库根目录用相应平台 Python 3.10+ 执行 `python tests/portable.py`（Linux 通常为 `python3`）。两套 ZIP 均通过校验、解压、页面响应、Worker、写入、停止和重启验证；非 root Linux 还检查不可写目录。见[便携测试](tests/portable.py)。 |

## 6. 给下一位 AI Agent 的启动提示

> 先读根目录 PROGRESS.md 和 README.md，运行 `git status -sb`、`git log -1 --oneline`。保留已有本地修改。根据任务台账和顶部接手结论选择下一项工作。先核对对应需求、设计和实际代码。仅实现本次任务，先用模拟数据，不要求真实凭据，不连接未授权的外部资源。优先验证失败场景和已有 M1 回归。更新本文件的状态、验证记录、阻塞和下一步，明确跳过的检查。未经要求不要推送或移动里程碑标签。

**维护规则：** 每次交接更新顶部日期、当前版本、下一项任务、相关任务行和验证记录。标明“实现但未验证”与“已验证”的区别；计划改变时同时修订相应设计及验收条件。不要把聊天记录、本机绝对路径、账号或临时链接当作项目依赖。
