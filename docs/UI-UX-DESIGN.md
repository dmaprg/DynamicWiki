# 界面与交互设计

[返回首页](../README.md) · [产品定义](PRODUCT.md)

**Modern Enterprise SaaS — Clean, Professional, Information-rich.** 先呈现需要行动的事实，再提供趋势、原始记录和证据。独立 Web 使用 DynamicWiki 品牌；ADO Extension 适配宿主主题和可用宽度，复用核心交互。

## 信息架构

```text
DynamicWiki   [Project ▾]     [Search project…   Ctrl+K]    Sync   Profile
─────────────────────────────────────────────────────────────────────────
Overview       Project overview                  [Last 30 days ▾] [Filter]
Activity       Updated 2 min ago · 4/5 sources current   [View sync status]
Ask AI
               Sprint progress   Open issues   Build success   Active risks
KNOWLEDGE
Wiki           Delivery trend                  Time in each stage
Explorer
Relationships  Attention required              Recent changes
Decisions      Item · Reason · Age · Source     Event · Related item · Time

INSIGHTS
Boards · Code · Pipelines · Quality · Risks · Reports

ADMIN
Connections · Settings
```

示意图为目标导航，不预置公司或 Workspace 选择器。项目切换时清除上一项目的搜索结果、详情和不可复用的过滤条件。未启用的能力不占用主屏，管理员可在设置中查看原因。

## 三条关键路径

1. **首次使用**：创建管理员 → 创建项目 → 连接 ADO → 选择资源和历史范围 → 预览读取、发布权限 → 可选 AI（可跳过）→ 启动同步。可在未连接时先进入空项目。首批结果可读，未完成区间标示覆盖进度。
2. **经理排查瓶颈**：概览选择时间范围 → 点击等待阶段 → 查看构成该数字的工单和停留时长 → 打开来源。返回保留筛选、排序和滚动位置。可分享链接，接收者按自身权限重新查询。
3. **开发者追溯变化**：搜索工单 → 左侧筛选来源与类型、中间切换列表/图/时间轴、右侧显示来源版本与关系证据 → 局部展开 → 跳转 PR 或部署记录。图谱不默认加载整个项目。AI 可基于当前可见证据继续提问。

## 视觉与状态规范

- 使用统一字体层级、间距、圆角和语义色变量。中性背景、单一主强调色，警告色留给异常。数字对齐，图表显示单位、时间区间、分母和定义。
- 支持浅色、深色及跟随系统；窄屏收起导航，详情变为抽屉。表格支持列选择、密度、键盘操作和可阅读的替代视图。
- 默认英文，文案使用本地化键。日期、数字与时区按用户设置。支持 `Ctrl+K` 全局搜索、可见焦点和键盘关闭浮层；以 WCAG 2.2 AA 为设计目标。
- 正常、同步中、部分同步、过期、离线、无权限与加载失败均有文字提示，不能仅靠颜色。无记录显示空状态；数据未知显示原因而非 `0`。
- 页面标明最后成功时间，部分失败可定位到来源。旧数据仅在仍获授权时展示。AI 关闭时搜索入口保留，模型失败不伪装为正常回答。

## 评审样例

用同一项目分别检查无数据、密集数据、长标题、部分同步和无权限状态；在独立浏览器及 ADO 窄面板验证关键路径。无需鼠标也应能从异常指标到达原始证据，图表应有等价表格或文本。
