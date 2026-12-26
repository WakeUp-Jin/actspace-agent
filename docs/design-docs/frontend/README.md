# 前端设计文档

桌面端 renderer（`apps/desktop`）与 web 客户端（`apps/web`）的设计规范。品牌总纲见根目录 [DESIGN.md](../../../DESIGN.md)。规则只写现行做法；决策过程与历史在 `docs/histories/`。

## 做什么事，读哪几份

每次都先读表里第一行的四份，再按任务读区域规范。规范的链接在下面「规范清单」。

| 要做什么 | 先读 | 再读 |
|---|---|---|
| 任何前端改动 | [新功能开发清单](front-新功能开发清单.md)（含 UI 自检）、[视觉 token](front-视觉token规范.md)、[文案与状态表达](front-文案与状态表达规范.md)、[组件与交互模式](front-组件与交互模式规范.md) | 下面对应区域 |
| 改颜色、字号、圆角、主题、强调色 | 视觉 token | 外观设置见设置页规范 |
| 新增或改动画、加载状态 | [动画规范](front-动画规范.md) | 对应区域 |
| 改任何界面上的文字、状态、空态、错误 | 文案与状态表达 | 对应区域 |
| 新增或改按钮、弹层、菜单、Tooltip、表格、设置行 | 组件与交互模式 | 对应区域 |
| 消息流、工具行、Thinking、审批（含插件修改审批卡） | 中间消息区 | 聊天区 Markdown 渲染；轮尾与导航 |
| 扩展页（含插件页、自写插件包、立即重启） | 扩展页 | 中间消息区（插件修改审批卡）；设置页 |
| 点文件交给外部应用、「打开方式」菜单 | [打开方式记忆](front-打开方式记忆规范.md) | 轮尾与导航 |
| 回复尾部操作、用量胶囊、轮次导航、压缩显示、交付卡片 | 轮尾与导航 | 中间消息区 |
| 轨迹页 | 轨迹视图 | 中间消息区 |
| 输入框、`/` 菜单、回复批注 | 聊天输入框 | 文件引用与回复批注（`@` 文件引用还没实现）；工作区、Git 与运行目标 |
| 侧栏会话列表、置顶、工作区分组 | 左侧会话栏 | 工作台布局 |
| 窗口布局、分栏、折叠、右侧面板外壳与文件打开 | 工作台布局与面板交互；右侧面板与文件渲染 | 文档面板 |
| Context 面板 | Context 面板 | 会话状态与数据流 |
| 子 Agent、后台任务、侧边对话 | 子 Agent 与后台任务 | 右侧面板与文件渲染 |
| 设置页、模型连接 | 设置页 | 组件与交互模式 §6 |
| Space、名册、订阅、渠道 | [Space V1 界面规范](../多智能体协作/front-space-V1-界面规范.md) | [渠道](../多智能体协作/agent-space-V1-07-渠道.md)、[订阅](../多智能体协作/agent-space-V1-06-订阅.md)；文案先过文案与状态表达 §2 |
| 资源占用、悬浮监控窗口 | 资源监控 | 设置页 |
| 使用统计、Harness 统计 | 统计页 | 设置页 |
| 会话数据、store、live 事件 | 会话状态与数据流 | Preload bridge 与 Mock |
| 新增 IPC、写 mock、写测试 | Preload bridge 与 Mock | 前端验证约定 |
| web / 手机端 | Web / PWA 客户端 | 视觉 token |
| 验收 | [前端验证约定](../../FRONTEND_VERIFICATION.md) | 新功能开发清单 §9 |

## 规范清单

- 全局：[新功能开发清单](front-新功能开发清单.md)（工程规则加 UI 自检）、[视觉 token](front-视觉token规范.md)、[动画](front-动画规范.md)、[文案与状态表达](front-文案与状态表达规范.md)、[组件与交互模式](front-组件与交互模式规范.md)。
- 布局：[工作台布局与面板交互](front-工作台布局与面板交互规范.md)（分栏、resize、折叠与恢复）、[左侧会话栏](front-左侧会话栏规范.md)、[右侧面板与文件渲染](front-右侧面板与文件渲染规范.md)、[打开方式记忆](front-打开方式记忆规范.md)、[扩展页](front-扩展页规范.md)、[设置页](front-设置页规范.md)。
- 聊天：[中间消息区](front-中间消息区规范.md)、[轮尾与导航](front-轮尾与导航规范.md)、[聊天区 Markdown 渲染](front-聊天区Markdown渲染规范.md)、[流式 Markdown 解析降频](front-流式Markdown解析降频规范.md)、[聊天输入框](front-聊天输入框规范.md)、[文件引用与回复批注](front-composer-file-mentions-and-response-annotations.md)（回复选区批注已实现；`@` 文件引用是未实现的目标设计）。
- 工作区：[工作区、Git 与运行目标](front-workspace-git-worktree-context.md)（新建页的工作区、分支、本机 / 远端、工作树）、[Environment 与 Git 操作](front-environment-and-git-actions.md)（顶栏的分支、Commit、Push）。
- 面板与页面：[文档面板](front-文档面板规范.md)、[Markdown 编辑与渲染](front-Markdown编辑与渲染规范.md)、[Context 面板](front-Context面板规范.md)、[子 Agent 与后台任务](front-子Agent与后台任务规范.md)、[轨迹视图](front-轨迹视图规范.md)、[资源监控](front-资源监控规范.md)、[统计页](front-统计页规范.md)。
- 数据与接入：[会话状态与数据流](front-会话状态与数据流规范.md)、[Preload bridge 与 Mock](front-preload-bridge与mock规范.md)、[Web / PWA 客户端](front-web-pwa客户端规范.md)（`apps/web` 手机端）。
- 相关：[Review 变更来源](../core-review-change-sources.md)、[Space 界面规范](../多智能体协作/front-space-V1-界面规范.md)。

demo 只用于选方向，选定后结论写进区域规范、demo 删除。已实现的界面就是视觉基准，浏览器里用 [mock 场景](../../../apps/desktop/src/renderer/mock/README.md)的 `?mock=` 地址打开。
