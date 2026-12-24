# 安装、CLI、升级与恢复

[返回首页](../README.md) · [交付路线](ROADMAP.md)

## 0.2.0-preview.15 本机预览版操作

当前是**本机单用户预览版**，不适合共享主机、远程访问或生产部署。ZIP 内提供应用、Node.js、SQLite、静态页面及依赖声明。校验文件供核对传输完整性，尚未提供发行签名。

| 操作 | Windows PowerShell | Linux |
| --- | --- | --- |
| 解压后启动 | `.\dynamicwiki.cmd start` | `./dynamicwiki start` |
| 版本、状态和诊断 | `.\dynamicwiki.cmd version`、`.\dynamicwiki.cmd status`、`.\dynamicwiki.cmd doctor` | `./dynamicwiki version`、`./dynamicwiki status`、`./dynamicwiki doctor` |
| 停止 | `.\dynamicwiki.cmd stop` | `./dynamicwiki stop` |
| 停止后备份 | `.\dynamicwiki.cmd backup snapshot.db` | `./dynamicwiki backup snapshot.db` |
| 恢复至新目录 | `.\dynamicwiki.cmd restore snapshot.db` | `./dynamicwiki restore snapshot.db` |

- 启动器在前台运行，默认监听 `127.0.0.1:8080`。`DYNAMICWIKI_PORT` 可指定端口；`DYNAMICWIKI_HOME` 指定持久目录，默认是 ZIP 解压目录内的 `data`。同一实例的所有命令应使用相同账户和持久目录。Linux 解压器未保留执行位时执行 `chmod +x dynamicwiki app/node`。
- 首次安装或从 preview.5 升级时，打开终端的 `Private password setup/reset` 链接，设置独立的本机密码（4–256 字符，可用四位数字，建议使用更长的独立密码，不要用 Microsoft 密码）。preview.6 的已有密码继续有效。管理员显示名不是登录凭据。私有链接具有完整管理员权限，切勿转发、截图或写入共享日志。不要将回环端口代理至外网。
- 日常收藏 `http://127.0.0.1:8080/`。登录后同一浏览器配置的标签页共享 HttpOnly 会话，其他浏览器需单独登录。会话最长 12 小时，重启后需重新登录。`Sign out` 注销该浏览器，不注销 Azure CLI。忘记密码时可通过本次启动的私有链接重设并使所有旧会话失效。此账户只能用于可信单用户设备，不提供多用户隔离。
- 首次创建管理员和项目后可继续添加项目，或打开 System status 查看最后一次刷新时的 API、数据库和 Worker 状态。Worker 默认只处理本地元数据和离线示例。
- `status` 仅适用于运行中的实例。`doctor` 也能离线检查已有的当前版本数据库。端口占用、重复启动、目录不可写及不兼容版本会中止操作。没有数据时先运行 `start`。
- 用 `stop` 后再 `backup`，备份文件不得已存在。恢复时先设置 `DYNAMICWIKI_HOME` 指向新的空目录，使用备份文件的绝对路径执行 `restore`，然后 `start` 核对数据。备份包含管理员和项目数据，应按原库同等级保护。
- 预览版仅支持启动时的 SQLite 版本迁移：升级已知旧版本前保留 `.bak` 快照，迁移失败回滚事务。升级演练应使用数据库副本；覆盖式升级、自动回退和系统服务注册尚未实现。
- 此版本首次启动升级到 schema 10。新版 `restore` 接受 schema 2–10 的备份，恢复旧库后先 `start` 完成迁移。回退请使用独立目录和对应版本的原始备份。备份含本机口令的盐和校验值、来源身份、资源名称、导入历史、检查点、定时设置及发布映射；恢复副本时不要注入后台凭据，以免恢复定时读写。
- 原默认团队看板选择自动归档，保留导入历史和其他资源选择。涉及看板的同步任务与定时授权失效；重新发现项目并核对项目级工作项类型，保存后再同步。后台读取和发布需要重新审批。

## Connections：离线预览与换机联调

### 准备

1. 旧程序先停机备份。将新版 ZIP 解压到**新目录**，不要覆盖 M1。可直接复制 ZIP 和校验文件到新电脑；Git 仓库不含 ZIP。若从 `dev` 源码运行，更新后执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm start`。只有需要分发时才运行 `pnpm run package`。
2. 全新试用不需要迁移本地数据。若要带上旧项目，先在新目录按上节恢复旧备份再启动。`System status` 中确认版本为 `0.2.0-preview.15`。
3. 登录并完成本机管理员设置。没有本地项目时仅可预览；要保存绑定，先在 `Projects` 中创建本地项目。只使用本人有权访问的组织和获准的测试账户。

### 无需 ADO 的本机体验

`Connections → Offline sample → Load sample → Discover resources`。应看到 Customer Platform 示例，包含两个仓库、四种默认工作项类型及额外类型 Bug、一条流水线、一个 Wiki。此模式不调用 Azure；切换方式后清除示例，不会在真实连接失败时用示例代替。

### 保存绑定与查看进度（示例和真实来源通用）

本机登录后自动复查上次连接的组织、身份和项目权限，恢复已保存选择和同步状态。浏览器只记住连接方式和标识，不保存 ADO 令牌。新浏览器优先使用数据库中最近更新的非空选择。若身份或可见性改变，请在 `Connections` 重新验证。工作项类型总数是项目 API 返回的去重启用类型数，不是团队看板或实际工作项数。

1. 确认 `Azure DevOps project` 和 `DynamicWiki project`，点击 `Discover resources`。各组独立全选或取消全选，已选项按名称置顶；在下方核对名称和差异。`Discard Changes` 恢复本次发现时的已保存选择，`Save Selection` 保存本地选择。定时设置在 `Synchronization` 页面。均不写入 ADO。
2. 选择按本地项目、组织、远端项目、身份和认证方式隔离。取消勾选并确认后默认停止同步、保留本地历史；重新选择可恢复。只有明确选择永久删除才清除该资源的本地历史，不影响远端或旧备份。不可验证的项不自动删除。冲突时重新发现再确认。
3. 保存后页面自动检查准备进度。出现 `Ready to sync` 后点 `Sync Now`。有未保存的勾选时先保存或放弃更改。默认使用已验证的 Azure CLI 或 PAT 账户执行一次只读导入，不授权后台轮询或发布。同步期间页面自动更新，也可点 `Refresh Status` 重新核验。重启中断的手动同步须重新触发。若已批准定时任务，则使用独立读取身份；自动发布开启时同步也会发布。
4. 应用内切页保留发现结果和草稿。浏览器按认证方式、实例和账户记住项目 ID，不保存 ADO 令牌。刷新网页后需重新试连，默认组织 `https://dev.azure.com/bardydx` 可修改。`Projects` 重新核验该账户的资源并显示同步状态与导入范围内的异常；`System status` 可查看 API、数据库、Worker 心跳及任务统计。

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
2. 选择一个 ADO 项目，点击 `Discover resources`。核对 Repositories、Work item types、Pipelines 和 Wikis。新选择和旧看板迁移时预选项目实际支持的 Epic、Task、Requirement、Change Request，需保存确认。同步时自动列出更多类型，也可提前展开。全选包括全部可用类型。新发现的类型不会自动加入已保存范围。类型无可读工作项时结果为零；查询失败不等于空结果。
3. 切换项目重新发现，确认不残留上一个项目的结果。无权访问、登录过期、网络不可达、限流或切换身份时应得到错误提示。联调反馈只需提供版本、认证方式、失败步骤和脱敏提示。
4. 使用上方保存步骤检查四组绑定。交互式试连不保存令牌、不读取文件正文、不写回 ADO。仅支持 Azure DevOps Services。以下后台功能独立授权。

## Living Wiki

### 查看导入记录和重试

在 `Connections` 发现已保存的项目后进入 `Synchronization`，点 `Refresh Status`。记录按资源和操作分类，点击 `View` 每页查看 50 条当前记录和来源链接。处理数包括版本及重读，不一定等于去重后的当前记录数。历史只记录升级后当前选择的最近运行。preview.4 手动同步遇到 404 时，升级可根据原检查点恢复中断操作，不需要先删除选择或重新导入。

资源 404 或不完整页面会记录失败并继续独立操作；身份变更或权限错误会停止扫描。部分结果只展示本次扫描已读的当前记录，不能发布。核对权限和资源后用 `Retry Failed Resources & Continue` 跳过已完成的操作，或 `Sync Now` 重新扫描。不能核验来源时不展示旧预览。

### Entra 交互发布

1. 打开 `Wiki` 自动从同步结果生成本地预览，不写入 ADO。可用 `Regenerate preview` 手动刷新。标准 9 节或完整 19 节目录按仓库展开。展开查看 Markdown，选择页面会包含祖先。缺少证据的主题只保留标题。
2. 选择目标项目（例如 `Devops`），自动列出可见 Wiki，只有一个时自动采用。手动发布可选来源 Wiki，但生成引用时按 Wiki ID 排除整个目标 Wiki，包括专属根页以外的页面。原始同步记录和资源清单保留。默认根页为 `/DynamicWiki-MCT-Live`，不要复用原 `/DynamicWiki-MCT`。发布时在现有 Wiki 下创建根页，不新建 Wiki。修改目标后须重新比较。只有完整同步结果可以比较和发布。
3. `Compare Changes` 按完整路径比较，显示 `Create`、`Replace`、`Unchanged`。核对内容与读者后，`Publish Now` 用当前 Entra 身份逐页写入。缺失或删除的根页和子页会按父页优先重建。确认替换会覆盖同路径的人工修改；未选和无对应路径的旧页保留。比较后内容或版本变化须重新比较。后台发布仍拒绝覆盖人工修改。不创建新的 ADO Wiki，不提升 ADO 权限。写入中断后重新比较并检查发布记录；已完成的页面不会回滚。
4. 首次升级时，在 `Compare Changes` 核对受管仓库目录的旧 ID 和新名称，单独勾选同意迁移。通过 ADO `pagemoves` 整体移动目录及全部子页，未选中的子页内容保留。名称冲突或旧目录内容被修改时停止；定时模板发布不会自行批准迁移。发布依次显示检查、逐页处理、目录迁移和排序，未变化的页面也计入已核对页数。`Publish completed!` 表示所有阶段成功。
   发布后按数字及字母升序调整已选同级页，包括内容未变的页面。只在根页放置带项目 ID 的 Web App 链接；回环地址指读者自己的电脑。搜索功能尚未上线，不再生成搜索和入口占位页，旧页不会自动删除。
5. 如果 ADO 未返回已选资源，暂时隐藏快照并显示受影响的资源类型。在 `Connections` 点 `Refresh Status` 重新核验。已完成的手动同步不会因临时发现失败而作废。只有重新验证全部选择后，才可恢复上版被错误标记的完整快照。

**报告和读者范围**

- `Sync Now` 区分资源数、操作数和已处理记录数。一个仓库包含提交、PR、文件树三项操作，全部成功才算该资源完成。记录总量需读取后才知道。`Markdown preview` 和两套模板的仓库目录使用资源名称，内部标识保持不变。
- 默认模式：要生成其他 Wiki 的链接，先在同一来源选择中勾选相应 Wiki，保存并同步。优先按页名和父目录名匹配唯一模板标题，然后用英文主题关键词匹配；未匹配的链接放在 References 下。每条链接只归入一个主题，不读取或复制 Wiki 正文。没有相应证据的主题只保留标题。

<a id="search-check"></a>
### M3.1 核心搜索验收

1. 选择已完整同步的项目，打开 **Synchronization → Search synced records**。真实来源每次查询会只读核验权限，无需发布 Wiki。也可用离线示例选择 Customer API 仓库并保存，等待同步完成。
2. 离线示例搜索 `export`，应包含 `Add export filters`；勾选 **Exact ID only**，改搜 `a123456`，应仅返回这一条提交。展开 **Imported version** 检查版本。真实项目请换成已同步的 ID，点击标题核对来源。
3. 选择指定资源和 **Commits**，把两个日期都设为 `2026-01-02`，应保留上述示例；换成 `2026-01-01`，应无匹配。日期按 UTC 且含首尾，无时间戳的记录不参与日期过滤。
4. 取消精确 ID、清空日期和过滤条件。真实项目可搜索常见词，超过 50 条时用 **Next / Previous** 翻页。搜索不存在的 ID 应显示无匹配并清除之前的结果。仅检索当前记录的 ID、标题和路径，不检索正文。

### MCT Overview 暂存发布

1. 以 Entra 连接 MCT，选中 `MCT.wiki`，保存并执行 **Sync Now**。每次更新前重新同步以发现新增、改名和移除的页面。
2. 在 Wiki 选择 Devops 的项目 Wiki 和 `/DynamicWiki-MCT-Live`，勾选 **Copy MCT Overview**。只读取 `/MCT Overview` 及其子页面正文，不使用其他 Wiki 的链接列表。按标题或父级主题生成独立子页，未匹配页放入 Imported；不进行 AI 改写。生成、比较和发布前都会重新读取正文，不在本地数据库缓存正文。
3. 查看来源路径、目标路径和 Markdown。建议全选以保留内部链接的目标。附件仍从 MCT 读取，读者需要相应权限。选择 **Compare Changes**，检查差异和目标读者范围，确认后才点 **Publish Now**。
4. 同路径的受管页面未被人工修改时才允许更新。遇到 Review，取消选择冲突页或先人工核对恢复后重新比较。路径冲突会停止生成。改名或改换模板可能产生新路径；不会自动删除旧页、未选页或仅存在于目标的页面。读取失败时修复权限或重新同步后重新生成。

手动和后台发布均禁止写入 MCT。复制模式不自动启用，不参与定时发布。真实环境中的附件显示及 ADO 权限需由用户验收。
- `Project Resources` 按仓库、工作项类型、流水线、Wiki 列出当前连接可见的资源并标注选择状态。手动发布还可能公开未选择或之前可见的名称，须在比较时核对读者；后台任务不扩展至未选资源。`Source Code` 列出本周仓库可见性变化。按组织、项目、账户和认证方式隔离，首次成功发现作为基线；记录每个资源最近一次可见性变化，发现失败不算移除。不可据此断言资源创建或删除。
- `Progress Summary` 使用当前已选工作项的修订历史，按过去一个月、14 天和本周一至今（UTC）分别列出创建、解决的工作项，每项在每个窗口内按事件类型去重。创建采用首版日期；进入 Resolved、Closed、Done 或 Completed 视为解决，连续完成状态不重复计数。自定义状态需要另行核实。
- `Settings` 中设置所有项目的瓶颈阈值，默认 14 天；重开后重新计时，移除、取消和拒绝不计入未解决。`Current Status` 汇总本周工作项、已选默认分支提交和构建结果，不推断部署。修改后重新比较并发布。

### 网页定时配置

启动前只注入独立的 `DYNAMICWIKI_SYNC_PAT`，需要发布再注入独立 `DYNAMICWIKI_PUBLISH_PAT`。在 `Synchronization → Scheduled synchronization and publishing` 输入读取账号 ID、间隔和授权确认；可另填发布账号与目标 ID、根页、模板和自动发布选项。页面不接收令牌。`Save Schedule` 保存设置并触发读取，自动发布会写入整个模板；`Disable Schedule` 在任务结束后停用。只支持一组选择，修改选择会撤销原设置。启动环境的 `DYNAMICWIKI_SYNC` 优先，需在启动配置中修改。下方的权限、读者范围及单用户限制同样适用。

**离线验证优先。** 选择 Offline sample 的四类资源，保存后点击 `Refresh Status`，展开 Markdown 预览。检查完成时间、历史覆盖时间、各资源当前记录数。示例自动同步，不会向 Azure 发送请求，也没有发布按钮。

### 独立后台身份

限单用户、同一可见范围的试点。生产环境、多用户、受限 Area Path、存在不同历史版本访问范围的项目均不适用。不得以后台账号扩大当前用户权限。仅在管理员核实所有选定资源（含全部可读历史）对用户和读取身份均可见后，才可声明 `uniformReadAccess`。否则保持关闭。

1. 保存选择，复制 `Living Wiki → Sync settings → Selection ID`。选择不变时保留授权；改变范围后需重新审批新 ID。一次只批准一组绑定。
2. 将下列 JSON 作为启动环境变量 `DYNAMICWIKI_SYNC`，替换示例标识。`readerId` 是独立读取账号的 ADO `authenticatedUser.id`，不是显示名。由授权的凭据管理工具向进程注入该身份的 `DYNAMICWIKI_SYNC_PAT`，只授予选定项目及资源所需的只读权限。不得复用交互登录、把令牌写入 JSON、仓库、日志或命令行。

```json
{
  "selectionId": "saved-selection-id",
  "readerId": "reader-account-id",
  "uniformReadAccess": true,
  "portal": "http://127.0.0.1:8080/"
}
```

3. 重启后匹配的任务自动执行。`Sync Now` 手动触发；失败后排除问题再重试。移除变量并重启可停用。读取身份不得与交互身份相同。后台身份变更后应重新批准。
4. 可选：仅向有独立认证的本机转发器开放 `POST /api/ado/hook`，转发器设置 `Authorization: Bearer <独立的 DYNAMICWIKI_HOOK_KEY>`。请勿暴露管理端口或使用管理链接。保留 ADO 事件的 `id`、`eventType`、`resourceContainers.project.id` 和 `resourceContainers.collection.id`，对应来源项目和实例。通知仅提示重新读取，不导入事件正文；无通知时轮询仍运行。

### 可选受管发布

默认关闭。**以下配置可能写入 ADO**，仅在独立审批后使用。先建立专用 Wiki 根页；可选择同组织另一项目，不得选择来源 Wiki 或复用手工目录。核实目标所有读者均可读取全部来源后，才可在上述 JSON 内添加 `publisher`。使用独立发布身份的 `DYNAMICWIKI_PUBLISH_PAT`，仅授予目标 Wiki 所需读写权限。目标项目及 Wiki 使用实际 ID，不能使用易变的名称。

```json
{
  "publisher": {
    "accountId": "publisher-account-id",
    "projectId": "destination-project-id",
    "wikiId": "destination-wiki-id",
    "root": "/Living Wiki",
    "audienceApproved": true,
    "automatic": false
  }
}
```

`automatic: false` 时先检查模板及目标，确认 `Sync & Publish` 后重新取数发布；`true` 时每次同步完成即核对并按需发布。`portal` 不得包含登录片段、查询或凭据；回环地址只打开读者本机。读者范围是管理员声明，不是自动 ACL 验证。权限变更时须立即停用并人工复核或下架已有发布，取消绑定不会删除远端页面。

发布逐页提交，不是整批原子操作。已存在但不受本实例管理的页面、人工编辑或版本冲突会中止发布；先核对 Wiki 历史和本地预览，必要时选择新的专用根页重新审批。不会强制覆盖。任务失败期间隐藏预览。当前仅做离线模拟验证，未验证真实组织、网络转发器、限额或大项目容量。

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
