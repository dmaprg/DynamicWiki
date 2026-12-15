# 安装、CLI、升级与恢复

[返回首页](../README.md) · [交付路线](ROADMAP.md)

## 0.2.0-preview.2 本机预览版操作

当前是**本机单用户预览版**，不适合共享主机、远程访问或生产部署。ZIP 内提供应用、Node.js、SQLite、静态页面及依赖声明。校验文件供核对传输完整性，尚未提供发行签名。

| 操作 | Windows PowerShell | Linux |
| --- | --- | --- |
| 解压后启动 | `.\dynamicwiki.cmd start` | `./dynamicwiki start` |
| 版本、状态和诊断 | `.\dynamicwiki.cmd version`、`.\dynamicwiki.cmd status`、`.\dynamicwiki.cmd doctor` | `./dynamicwiki version`、`./dynamicwiki status`、`./dynamicwiki doctor` |
| 停止 | `.\dynamicwiki.cmd stop` | `./dynamicwiki stop` |
| 停止后备份 | `.\dynamicwiki.cmd backup snapshot.db` | `./dynamicwiki backup snapshot.db` |
| 恢复至新目录 | `.\dynamicwiki.cmd restore snapshot.db` | `./dynamicwiki restore snapshot.db` |

- 启动器在前台运行，默认监听 `127.0.0.1:8080`。`DYNAMICWIKI_PORT` 可指定端口；`DYNAMICWIKI_HOME` 指定持久目录，默认是 ZIP 解压目录内的 `data`。同一实例的所有命令应使用相同账户和持久目录。Linux 解压器未保留执行位时执行 `chmod +x dynamicwiki app/node`。
- 管理员名称是显示名，不是口令。启动终端打印的私有访问链接授予当前进程的完整管理员权限，切勿转发、截图或写入共享日志。浏览器将访问值保存在当前标签会话，重启后需打开新链接。不要将回环端口代理至外网。
- 首次创建管理员和项目后可继续添加项目，或打开 System status 查看最后一次刷新时的 API、数据库和 Worker 状态。Worker 只处理本地已选资源元数据，不连接 ADO。
- `status` 仅适用于运行中的实例。`doctor` 也能离线检查已有的当前版本数据库。端口占用、重复启动、目录不可写及不兼容版本会中止操作。没有数据时先运行 `start`。
- 用 `stop` 后再 `backup`，备份文件不得已存在。恢复时先设置 `DYNAMICWIKI_HOME` 指向新的空目录，使用备份文件的绝对路径执行 `restore`，然后 `start` 核对数据。备份包含管理员和项目数据，应按原库同等级保护。
- 预览版仅支持启动时的 SQLite 版本迁移：升级已知旧版本前保留 `.bak` 快照，迁移失败回滚事务。升级演练应使用数据库副本；覆盖式升级、自动回退和系统服务注册尚未实现。
- 此版本首次启动将 M1（schema 2）或 M2.3（schema 3）数据库升级到 schema 4。新版 `restore` 接受 schema 2、3、4 的备份，恢复旧库后先 `start` 完成迁移。回退请使用独立目录和对应版本的原始备份。新备份还包含来源身份、资源名称和绑定，必须妥善保管。

## Connections：离线预览与换机联调

### 准备

1. 旧程序先停机备份。将新版 ZIP 解压到**新目录**，不要覆盖 M1。可直接复制 ZIP 和校验文件到新电脑；Git 仓库不含 ZIP。若从 `dev` 源码运行，更新后执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm start`。只有需要分发时才运行 `pnpm run package`。
2. 全新试用不需要迁移本地数据。若要带上旧项目，先在新目录按上节恢复旧备份再启动。`System status` 中确认版本为 `0.2.0-preview.2`。
3. 用启动终端中的私有链接进入，完成本机管理员设置。没有本地项目时仅可预览；要保存绑定，先在 `Projects` 中创建本地项目。只使用本人有权访问的组织和获准的测试账户。

### 无需 ADO 的本机体验

`Connections → Offline sample → Load sample → Discover resources`。应看到 Customer Platform 示例，包含两个仓库、一个默认团队看板、一条流水线、一个 Wiki。此模式不调用 Azure；切换方式后清除示例，不会在真实连接失败时用示例代替。

### 保存绑定与查看进度（示例和真实来源通用）

1. 确认 `Azure DevOps project` 和 `DynamicWiki project` 两个下拉框，点击 `Discover resources`。勾选所需资源，例如 Customer API 和 Stories，点击 `Save bindings`。仅在本机保存，不修改 ADO。
2. 保存按本地项目、来源组织、远端项目、身份和认证方式隔离。再次保存会替换该范围内**当前可见**的选择。取消勾选并保存会删除被移除项的本地名称历史；权限不明的项不展示，也不自动删除。权限或其他窗口更改导致冲突时重新发现再确认。
3. `Bindings saved` 表示已提交选择，不代表后台处理完成。稍后点击 `Reload saved selection`，应看到 `Metadata: completed · 2/2`。这是一次重新核验，会丢弃未保存勾选；不持续轮询 ADO。进度不可核实时不显示旧计数。任务失败可在排除故障后重新保存。
4. 重启后按原方式重新试连，选同一对项目并重新发现。确认已选项和进度恢复。切到另一项目应看不到前一项目的绑定；连接身份切换后必须重新试连。示例与真实绑定不共享。

### 方式 A：Microsoft Entra ID（推荐）

在运行 DynamicWiki 的电脑上安装 Azure CLI，使用同一系统账户在终端执行 `az login --allow-no-subscriptions`，按提示登录目标组织所属租户。多租户环境可按组织要求使用 `--tenant`。新安装 CLI 后应重新打开终端再启动应用，确保 `az` 可用。网页选择 `Microsoft Entra ID`；不需要提供 PAT。登录由 Azure CLI 管理，应用不负责登出 CLI。

### 方式 B：个人访问令牌（PAT）

仅在公司允许时使用目标组织的短期、最小只读 PAT。项目列表需要 Project and Team (Read)，四组资源分别需要 Code (Read)、Work Items (Read)、Build (Read)、Wiki (Read) 及对应项目权限。不使用 Full access。不要把 PAT 放入组织地址、聊天、仓库或命令行参数。

Windows 在解压目录打开 PowerShell，使用以下方式为本次启动提供 `DYNAMICWIKI_ADO_PAT`，在提示框中输入。源码模式把启动行替换成 `pnpm start`。

```powershell
$inputPat = Read-Host 'Azure DevOps PAT' -AsSecureString
try {
    $env:DYNAMICWIKI_ADO_PAT = [System.Net.NetworkCredential]::new('', $inputPat).Password
    .\dynamicwiki.cmd start
} finally {
    Remove-Item Env:DYNAMICWIKI_ADO_PAT -ErrorAction SilentlyContinue
    $inputPat.Dispose()
}
```

Linux Bash 可用 `read -rsp 'Azure DevOps PAT: ' ado_pat; echo`，然后 `DYNAMICWIKI_ADO_PAT="$ado_pat" ./dynamicwiki start`，退出后 `unset ado_pat`。环境变量不是密钥保险库；仅限可信单用户设备。应用不把 PAT 返回网页或写入数据库，也不将其传给 Worker。更换 PAT 后重启。网页选择 `Personal access token`。

### 两种方式的验收步骤

1. 填写组织名或 `https://dev.azure.com/组织名`，不要附加项目名。点击 `Test connection`，确认身份显示与预期一致，并比对当前账户可见的项目列表。
2. 选择一个 ADO 项目，点击 `Discover resources`。分别核对 Repositories、Boards（仅默认团队）、Pipelines 和 Wikis。`No visible items` 与 `Unavailable` 不同；单独一组失败不覆盖其他组的成功结果。
3. 切换项目重新发现，确认不残留上一个项目的结果。无权访问、登录过期、网络不可达、限流或切换身份时应得到错误提示。联调反馈只需提供版本、认证方式、失败步骤和脱敏提示。
4. 使用上方保存步骤检查四组绑定。仅持久化范围、身份标识、凭据引用和本地元数据，不保存令牌、不读取文件正文、不写回 ADO。尚不支持 Azure DevOps Server、任意主机或持久化后台授权。

参考：[Microsoft 官方 ADO 认证示例](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/rest/samples?view=azure-devops)。

## 目标发行契约（后续阶段）

当前只规划 **Windows x64 与 Linux x64 自包含 ZIP**。其他架构、包管理器、一键安装脚本和 Docker 可在后续复用同一启动与迁移流程，不是首期安装前提。以下为目标设计，不是当前可用命令清单。

## 解压即启动

1. 取得对应系统的 ZIP、签名和校验信息，验证发行来源与完整性。包内含启动器、Node.js 运行时、API、Worker、前端静态资源、SQLite 驱动、迁移及许可清单。无需联网下载字体或依赖。
2. 解压到本机可读写位置。Windows 运行 `.\dynamicwiki.exe start`；Linux 运行 `./dynamicwiki start`。Linux 包保留执行位；解压工具丢失权限时说明如何使用 `chmod +x ./dynamicwiki` 恢复。
3. 默认仅监听本机回环地址，在终端打印实际访问地址。首次启动完成管理员初始化并进入项目向导。端口占用、数据库不兼容或目录不可写时明确中止，不创建替代空库。
4. 可选注册为 Windows Service 或 systemd 服务，明确指定运行账户和持久目录。仅安装系统服务时按需提升权限。启用团队远程访问前配置 HTTPS、身份验证及访问策略。

ADO Extension 单独安装，需要宿主可访问的 HTTPS 服务地址及对应平台授权。没有扩展、没有入站事件地址时，独立 Web 与定时同步仍可使用。

## 目录约定

| 目录 | 用途 |
| --- | --- |
| `app/versions/<version>` | 不可变版本文件，启动器按当前版本指针选择 |
| `config` | 实例设置与凭据引用，升级时不覆盖用户配置 |
| `data` | SQLite、受管文件、可重建索引；与版本目录分离 |
| `backups` | 带版本、清单与校验信息的一致性快照 |
| `logs` | 轮转日志，默认不保留敏感内容 |

便携模式默认使用解压根目录下的持久目录，可显式指定外部路径。升级不得通过删除整个安装目录完成。凭据由受保护的存储管理，跨主机恢复需单独重新授权或按批准流程迁移。

## 统一 CLI

| 命令组（前缀 `dynamicwiki`） | 语义 |
| --- | --- |
| `setup`、`start`、`stop`、`restart` | 初始化与进程管理；启动前检查同一数据目录是否已有实例 |
| `status`、`version`、`doctor` | 显示 API、Worker、数据库、迁移、磁盘、队列与各来源同步状态；未配置 AI 不算故障 |
| `service install`、`service uninstall` | 注册或移除自启动，不删除项目数据 |
| `sync`、`reindex` | 按项目安排持久化任务，返回任务标识；入队不代表处理完成 |
| `backup`、`restore` | 创建一致性快照，校验后在维护模式恢复 |
| `upgrade`、`migrate` | 应用已验证的发行包、执行版本迁移；跨库迁移使用显式源和目标 |

命令失败返回非零退出码，提供可处理的原因。诊断区分必需组件错误与可选功能禁用。无人值守操作不得默认覆盖现有数据。

## 升级与回退

默认由管理员批准升级，支持从离线发行包执行。升级器独立于被替换的运行进程。

1. 验证目标平台、发行签名、摘要、允许的版本路径、剩余空间和备份可用性。预检查失败保持当前版本运行。
2. 进入维护模式，停止新写入及任务领取，等待在途事务结束。写入升级阶段记录，保证意外断电后可判断下一步。
3. 备份数据库、配置、受管文件和版本清单。SQLite 使用一致性备份机制，不只复制运行中的主数据库文件。验证快照可读后继续。
4. 解压到新版本目录，执行有版本记录的迁移，切换版本指针。维护模式下检查 API、Worker、存储契约和代表性查询，禁止对外发布。
5. 成功后恢复服务和补偿同步。失败时停止新版本，恢复旧程序；若数据格式不向后兼容，同时恢复匹配快照。恢复验证失败则保持维护模式并报告，不带错库启动。

## SQLite → PostgreSQL（企业版发布门槛）

提供预检、试迁移、正式迁移和核对报告。暂停写入并备份，从只读源导入空目标，保持内部标识、版本和时间语义。按项目核对实体、历史、关系、人工决定、权限、任务、检查点与发布映射；检查孤立引用、关键内容摘要和代表性指标。重建全文索引并复测搜索权限。

只有全部核对通过才切换配置并恢复写入。切换前失败继续使用原库；目标产生新写入后不得直接切回过期源库，须先保全并核对新增数据。迁移工具与恢复演练均通过后才允许企业版发布。
