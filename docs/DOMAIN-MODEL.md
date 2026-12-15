# 领域模型

[返回首页](../README.md) · [知识模型](KNOWLEDGE-MODEL.md)

## 项目是当前组织边界

一个实例管理多个逻辑项目。项目是用户对资源的组合，不是某个厂商项目的副本。当前不要求用户创建 Workspace，不建立公司或部门表。项目使用稳定的内部 ID，授权与资源绑定均以项目为范围；未来可以通过项目分组和独立的授权规则扩展部门视图，无需改写来源标识。

```mermaid
erDiagram
    PROJECT ||--o{ BINDING : selects
    CONNECTION ||--o{ BINDING : provides
    BINDING ||--o{ CHECKPOINT : tracks
    BINDING ||--o{ ENTITY : imports
    ENTITY ||--o{ REVISION : records
    ENTITY ||--o{ RELATION : source
    ENTITY ||--o{ RELATION : target
    RELATION ||--|{ EVIDENCE : supported_by
    PROJECT ||--o{ MEMBER : authorizes
    PROJECT ||--o{ PUBLICATION : owns
```

该图表达概念关系，不是冻结的数据库表结构。

| 对象 | 含义与不变量 |
| --- | --- |
| Project | 名称、时区、统计规则及状态映射。重命名不改变内部 ID。 |
| Connection | 指向一个外部实例及其授权配置，保存凭据引用。连接可用不代表所有项目成员有权访问。 |
| Binding | 选择某连接下的资源范围、能力和用途，如读取某仓库或发布到指定 Wiki 目录。读、写分别配置。 |
| Checkpoint | 按绑定、资源流和分区保存游标、来源水位与最近成功时间。修改筛选范围后重新对账。 |
| Entity / Revision | 规范化业务对象及来源版本。多个筛选条件命中同一对象只计一次；实现时可用绑定关联表记录覆盖范围。 |
| Relation / Evidence | 项目内的有向关系与支持该关系的具体来源；允许并存多份证据。 |
| Member | 本地用户与项目角色。外部身份按提供方和稳定身份标识映射，不按显示名合并。 |
| Publication | 目标绑定、受管页面标识、输入版本、远端版本和生成摘要。用于核对、冲突处理和追溯。 |

## 存储契约

应用面向业务操作而非通用 SQL：项目与授权查询、对象和版本写入、关系与证据查询、任务认领、检查点、发布记录、全文检索。允许一个工作单元原子提交“对象版本 + 下一批任务 + 检查点”。

- 关系和权限校验以项目为范围；同一个来源被不同项目引用时不能共享未经授权的派生结果。
- 稳定 ID、UTC 时间、版本排序、空值、删除标记、唯一性和分页顺序在两种数据库上有相同语义。相同时间用稳定 ID 打破排序并列。
- 数据库方言、全文索引、任务锁和迁移脚本由适配器负责。全文相关性排名允许不同，精确标识命中和权限约束必须一致。
- 事实、历史、人工确认、访问配置和发布映射是持久数据。索引、向量、图表缓存可按版本重建，不作为迁移唯一依据。

首期只实现 SQLite；使用同一组重复导入、跨项目隔离、失败回滚和任务恢复样例约束后续 PostgreSQL 实现。迁移流程见[部署设计](DEPLOYMENT.md)。
