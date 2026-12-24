# 连接器与同步设计

[返回首页](../README.md) · [领域模型](DOMAIN-MODEL.md)

**交互式暂存复制**：[MCT Overview 导入](../apps/server/src/wiki-import.ts)与常规同步分开。完整同步后由用户勾选，用只读 Entra 客户端按路径读取正文，按主题生成 Devops 预览。复用发布记录的目标路径、所有者和内容摘要保护人工修改；不保留本地正文副本，不写入 MCT。

## 按能力组合

连接器声明可用能力及其限制；项目绑定选择能力、资源和方向。连接器负责调用厂商 API、分页、字段映射、错误分类及来源链接。领域层不识别厂商 SDK 类型。

| 能力 | ADO 首个实现 | 后续可替换来源举例 |
| --- | --- | --- |
| SourceControl | Azure Repos：仓库、提交、分支、PR、文件变化 | GitHub、GitLab、Bitbucket |
| WorkItems | Boards：工作项、修订、评论、迭代、链接 | Jira、GitHub Issues |
| Pipelines | 定义与 YAML 版本、运行、阶段、制品和可得的部署记录 | Jenkins、GitHub Actions |
| Documents | Wiki 页面、版本、仓库 Markdown | Confluence、其他 Git 文档 |
| Publisher | 指定 Wiki 的受管页面 | Confluence 等受控发布目标 |
| Events / Access | Service Hooks、资源可见性核验 | 各平台事件和权限接口 |

后续来源是扩展示例，不是兼容性承诺。首个验证对象是 Azure DevOps Services；Server 的版本、认证、扩展及事件差异单独验证。缺少某项能力不阻断其他数据流。

## 契约与错误

M2.1–M2.2 已提供[只读契约](../apps/server/src/connectors.ts)与[连接存储](../apps/server/src/storage.ts)。绑定后的读取应先以已授权项目 ID 和绑定 ID 调用 `ConnectionStore.resolve`，找不到时停止，不接受客户端拼装的资源范围。连接可复用，绑定在项目内按连接、能力、资源去重。`credentialRef` 只存 `ref:<名称>` 或空值，不是密钥存储。

M2.3 的 [Azure DevOps Services 发现适配器](../apps/server/src/ado.ts)只列出绑定前可见的资源。`POST /api/ado/test` 验证组织、当前身份并分页列出项目；`POST /api/ado/resources` 复查来源实例和账户 ID，再并行列出指定项目的仓库、工作项类型（`wit/workitemtypes`）、Pipeline 和 Wiki。发现使用固定 `dev.azure.com` 的 GET，不跟随登录跳转。单次发现有超时与分页上限，不完整的列表按失败处理。示例模式独立于真实认证。

本机管理员显式选择自身 Azure CLI 身份或本次启动的 PAT，凭据不写库。身份一致性检查不是团队权限模型，不能将历史发现结果用作后续读权限证明。

M2.4 [绑定服务](../apps/server/src/bindings.ts)在 `POST /api/ado/selection` 和 `/api/ado/selection/save` 重新核对当前身份、组织实例、远端项目和资源列表。不同认证方式分开保存，示例独立。保存使用上一快照的 revision 防止旧页面覆盖新选择；未知权限不视为删除。`POST /api/ado/bound` 按相同范围及 `resource: { capability, resourceId }` 限定单项元数据读取，必须同时已绑定且当前可见。发现列表可以显示可选项，不能代替绑定授权。页面是请求时快照，不提供持续撤权通知；多用户、内容级和搜索权限待后续实现。

M2.5 [元数据任务](../apps/server/src/jobs.ts)以本地项目和来源连接为单位。保存选择、暂存可见名称和入队同事务；新保存使旧任务租约失效。Worker 每批最多处理 25 项，以绑定 ID 顺序推进。名称摘要用于版本去重，不是上游提交版本。元数据任务只处理本地快照；交互凭据不传给 Worker。

### M2.6–M2.8 本机实现

- [导入适配器](../apps/server/src/imports.ts)：默认分支提交、仓库 PR、文件路径与对象 ID、项目内选定类型的工作项修订、Wiki 页面链接、当前流水线定义和已结束的构建运行。工作项读取通过只读 `POST wit/wiql` 限定 `@project` 和所选类型，按递增 ID 每批读取 100 项，逐项分页读取修订。类型选择不继承旧团队看板授权。只保存规范化字段，不下载源文件、Wiki 正文或日志。历史范围为所选资源当前可读历史；不推造首次观测前的状态。
- [同步任务](../apps/server/src/sync.ts)：按保存的选择和稳定绑定顺序逐页处理；租约 120 秒，页记录、版本、游标、下一步同事务。提交与运行每 15 分钟按上次扫描起点向前重叠 15 分钟；其余清单和修订重新核对并去重。每天重新扫描历史。只有完整清单才移出当前覆盖范围，不据此声称已删除。历史水位与完成时间分开。临时故障最多三次，遵循限流延迟；失败和部分状态不展示快照。
- 服务钩子按选择及事件 ID 去重七天，扫描中到达的通知合并为一次追加扫描。事件内容不直接入库，不按事件声称的顺序更新对象。无公网入口时使用轮询。
- [受管模板](../apps/server/src/living-wiki.ts)：按绑定生成，明细最多展示 50 条，Git 文件列出路径而非源码。发布记录保存路径、来源、远端版本、内容摘要和待确认写入意图；不使用生成时钟改变内容。配置、授权和限制见[部署手册](DEPLOYMENT.md#living-wiki)。

`readBoundPage` 校验连接与能力，发现范围外记录时拒绝整页。来源身份由逻辑项目、提供方、来源实例、命名空间、类型与外部 ID 组成，不包含连接 ID、凭据或版本。`complete: false` 页即使没有记录也必须继续，不能推进覆盖水位。完整空页、未知覆盖时间和读取失败是不同状态。这里的范围一致性检查不能替代上游访问授权。

读取请求带项目绑定、分区、页游标和增量边界。结果包含规范化记录、来源版本、下一页、是否完整以及覆盖时间。分页游标不等于已完成的全局水位。事件只提示“哪项可能变化”，必要时重新读取权威资源。

| 结果 | 调度行为 |
| --- | --- |
| 成功或完整空页 | 按来源分页语义提交检查点；完整空页与读取失败分开 |
| 限流或临时不可用 | 尊重服务端重试提示，退避并限制并发；超过上限保留失败任务以供重放 |
| 未授权或权限不足 | 暂停对应范围，立即限制相关数据可见性，提示管理员处理 |
| 不支持、版本不兼容 | 在能力清单和界面标明原因，不生成虚假零值 |
| 找不到对象 | 区分删除、范围变化和不可见；仅在确认删除后写入删除标记 |

## 同步生命周期

1. **发现与选择**：列举允许资源，记录明确选中的范围、历史窗口和状态映射。默认只读，发布独立授权。
2. **全量导入**：开始时记录来源边界；可用时先登记事件。分页提交，完成后从起始边界重放变化，避免扫描期间漏项。
3. **增量更新**：按事件定位资源，同一事件重复到达不重复生成版本；无外部回调入口时按资源流增量轮询。ZIP 本机模式不要求开通公网入口。
4. **补偿对账**：对时间游标保留重叠窗口，以稳定 ID 和版本去重。对不提供可靠增量的定义或页面做周期清单核对。只在完整、同范围、同权限的扫描后处理消失对象。
5. **反向发布**：只操作受管页面。记录目标标识、生成摘要和远端版本；匹配自身写入时不再次安排相同生成任务，不忽略其后的人工编辑。

## 跨来源契约测试

用模拟 Git 和模拟 Board 建立独立连接。工作项 `CRM-42` 与两个仓库中的同名分支只在项目允许的映射范围内关联。替换 Board 实现后，同一查询和图表不改业务代码。再停用 Board，Git 仍能同步，界面标明工作项覆盖不全。

官方参考：[ADO REST API](https://learn.microsoft.com/en-us/rest/api/azure/devops/) · [Service Hooks 事件](https://learn.microsoft.com/en-us/azure/devops/service-hooks/events?view=azure-devops) · [Wiki 页面写入与版本条件](https://learn.microsoft.com/en-us/rest/api/azure/devops/wiki/pages/create-or-update?view=azure-devops-rest-7.1) · [扩展 Hub](https://learn.microsoft.com/en-us/azure/devops/extend/develop/add-hub?view=azure-devops)。
