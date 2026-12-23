# 设计文档索引

`docs/design-docs/` 是设计文档的唯一索引：回答「为什么这么设计、边界在哪里、哪些方案被排除」。实施步骤在 `docs/exec-plans/`，外部资料与调研在 `docs/references/`，决策时间线在 `docs/histories/`。

## 目录规则

- `docs/design-docs/` 下最多一层专题目录；只有至少两份长期强关联、放在一起能降低查找成本的文档才建专题目录。
- 跨专题入口、基础原则和无法形成稳定专题的独立设计放在根层。
- 专题目录内保留 `agent-`、`front-` 文件名前缀。
- HTML 原型随所属专题放置，入口需说明用途；选定方向后结论写进规范，原型删除，需要时查 git 历史。
- 当前实现变化要同步设计文档，但不把实现流水账堆进设计入口；设计文档开头最多一行说明它管什么。
- 设计文档和 HTML 原型里写界面文字时，按 [文案与状态表达规范](frontend/front-文案与状态表达规范.md) §2–3 来，不写解释性小字。不管专题目录在哪，都按这条来。

## 专题目录

| 目录 | 内容边界 | 入口 |
|---|---|---|
| `agent-plugin-runtime/` | v2 插件化 Runtime：总体架构、Profile / Bundle / Patch、Cordis 事件 ABI、包结构、Session 与 Tool 公共契约、测试策略、Host 部署 | [README](agent-plugin-runtime/README.md)、[总体架构](agent-plugin-runtime/agent-target-overall-architecture.md) |
| `agent-runtime/` | Agent 形态与工作模式、Journal 观测数据契约、会话记录 Markdown、渐进式会话加载 | 见下面「没有专题入口的目录」 |
| `model-context/` | 多供应商、模型目录与费用、token usage、Context Projection | 见下面「没有专题入口的目录」 |
| `上下文管理引擎设计/` | 请求前怎样组装上下文，何时披露、压缩 | [专题入口](上下文管理引擎设计/README.md) |
| `tool-system/` | Skill、Web / 图片工具、工具输出引用、工具预览契约、受控子进程、脚本执行、操控电脑 | 见下面「没有专题入口的目录」 |
| `execution-safety/` | Tool Runtime、权限模式、审批、Grant、Bash 硬防线、沙箱 | [README](execution-safety/README.md) |
| `browser/` | Browser Bridge、ActSpace 集成与 canonical command | [入口](browser/agent-browser-use-index.md) |
| `collaboration/` | 子智能体、后台任务、侧边对话 | 见下面「没有专题入口的目录」 |
| `自进化的方案设计/` | 修改、审批、验证与上线 | [专题入口](自进化的方案设计/README.md) |
| `架构优化/` | 插件划分、服务与客户端、跨服务调用、借用工具 | [专题入口](架构优化/README.md) |
| `多智能体协作/` | Space、名册与渠道，工作台怎样呈现协作 | [专题入口](多智能体协作/README.md) |
| `frontend/` | 桌面端与 Web 客户端的视觉、组件、区域与页面规范 | 前端相关一律从 [frontend/README.md](frontend/README.md) 进入 |

## 根层文档

- [产品概念初稿](ActSpace产品概念思路初稿.md)保留定位、术语起源和视觉构想。当前用词见[Space 概念决策](多智能体协作/agent-space-概念决策.md)。
- [目录布局](core-directory-layout.md)：主目录与桌面端目录的分工、环境变量、规则文件、Skill 来源和开发版隔离。
- [存储与可观测性边界](core-storage-and-observability.md)：Session、artifact、缓存在主目录里的物理布局，设置与凭据，Journal 与 Projection 边界，日志和可观测性边界。
- [数据存储结构与职责](core-data-storage-design.md)：Session 数据包是唯一事实源；接纳与落盘、按用途读取、SQLite 查询读模型。
- [Review 设计规范](core-review-change-sources.md)：Git-first 只读 Review 的范围、结构化 diff、刷新时机和大 Diff 加载。
- 官网按[内容来源](../../apps/site/CONTENT_SOURCES.md)和[现行设计](../../apps/site/DESIGN.md)维护。

## 没有专题入口的目录

下面几个目录没有自己的 README，逐篇列在这里。其余专题从上表的入口进。

`agent-runtime/`：

- [形态与模式](agent-runtime/agent-forms-and-modes.md)：插件组合怎样形成形态，`chat`、`plan`、`agent` 三种模式各有哪些能力、怎样切换。
- [观测模型](agent-runtime/agent-observability-trace-model.md)：Journal、Context、Usage 与 Trajectory 的数据和安全边界。
- [渐进式会话加载](agent-runtime/agent-progressive-session-loading.md)：会话浏览怎样按需加载。
- [会话记录 Markdown](agent-runtime/agent-session-transcript.md)：每个会话派生的 `transcript.md` 长什么样，Agent 怎样读历史会话。
- [编辑提问重发](agent-runtime/agent-edit-resend-rewind.md)：从某一轮重来时日志、后台任务和附件怎么处理；空闲发送不进队列。

`model-context/`：

- [多供应商与模型管理](model-context/agent-multi-provider-llm.md)：模型配置归谁、连接怎样隔离、各用途怎样选模。
- [模型目录与使用费用](model-context/agent-model-catalog-and-usage-cost.md)：模型目录怎样生成和同步，费用按什么来源估算。
- [Context 面板与模型事实](model-context/agent-context-model-facts-and-composer.md)：输入框选择、会话记录和实际模型之间的关系。
- [Token usage 与 Context 状态](model-context/agent-token-usage-and-context-state.md)：用量和上下文占用怎样记录、怎样投影。

`tool-system/`：

- [Skill 加载](tool-system/agent-skill-loading.md)：Skill 从哪些来源发现，怎样进入上下文。
- [Web 工具](tool-system/agent-web-tools.md)：`web_fetch`、`web_search` 和 Chat 模式的 `web` 门面。
- [深度搜索与文档解析](tool-system/agent-deep-search-and-document-parsing.md)：`deep_search` 和 `read_document` 的调用、权限与费用。
- [图片检查](tool-system/agent-image-inspection-tool.md)、[图片生成](tool-system/agent-image-generation-tool.md)：看图和生图两个工具的调用边界。
- [工具输出、文件引用与图片输入](tool-system/agent-tool-output-references.md)：输出超长时怎样截断、怎样回读完整结果。
- [工具预览契约](tool-system/agent-tool-preview-design-guidelines.md)：工具事实怎样映射成客户端预览。
- [受控子进程](tool-system/agent-subprocess-runner-guidelines.md)：Grep / Glob 与 Bash、PowerShell 起子进程的边界和取消。
- [脚本执行](tool-system/agent-script-execution.md)：模型怎样经 Bash 或 PowerShell 跑脚本，解释器、临时目录和审批。
- [Windows 命令执行与 PowerShell 插件](tool-system/agent-windows-shell.md)：Windows 上用哪个命令工具，怎样选解释器和沙箱。
- [操控电脑与操作光标](tool-system/agent-computer-use.md)：macOS 单窗口操控的授权、后台与前台、截图预算。

`collaboration/`：

- [子智能体](collaboration/agent-subagent-runtime.md)：子智能体的工具、子会话、权限、Fork、外部子智能体和已知边界。
- [后台任务](collaboration/agent-background-tasks.md)：任务登记表、`task_*` 工具和通知。
- [侧边对话](collaboration/side-chat-design.md)：侧边对话是什么、模块边界和被排除的方案。

`browser/`：[入口](browser/agent-browser-use-index.md) → [集成设计](browser/agent-browser-use-integration-design.md)（含协议与安装）→ [命令面](browser/agent-browser-use-command-surface.md)。

## 阅读路线

- Agent Runtime：[总体架构](agent-plugin-runtime/agent-target-overall-architecture.md) → [Runtime 文档导航](agent-plugin-runtime/README.md) → [Task / Run 生命周期](agent-plugin-runtime/agent-task-run-lifecycle.md)；涉及 Journal 观测读[观测模型](agent-runtime/agent-observability-trace-model.md)；再按任务进入模型、工具、执行安全、Browser 或协作专题。
- 测试怎么跑、怎么保证真的在跑：[测试策略](agent-plugin-runtime/agent-testing.md)。
- 官网与公开内容：[CONTENT_SOURCES](../../apps/site/CONTENT_SOURCES.md) → [发布记录维护](../releases/README.md)。
