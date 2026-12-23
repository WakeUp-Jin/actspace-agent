# 工具权限分级：deny / ask / allow 的语义、环境契约与调度分层

合并自四篇：工具权限调度（v1）、破坏性工具区分 deny/ask/执行环境、沙盒下 deny 与 ask 的语义分界（含 .git 延迟执行逃逸）。后两篇的核心判断标准至今适用；`ToolScheduler` 是 v1 实现，v2 已由 Permission Runtime（见 [权限准入与审批生命周期](../2026-09/permission-admission-and-approval-lifecycle.md)）取代，下文标为历史背景。

## 1. 分清拒绝、审批和允许

早期 ToolScheduler 案例把权限判断从执行器中分离。当前[权限模型](../../design-docs/execution-safety/agent-tool-permission-model.md)规定了 Host 上限、模式、工具检查、可复用授权和审批的先后关系。看到“高风险”还不能推出最终决定。

| 决定 | 下一步 |
|---|---|
| `deny` | 拒绝执行。硬拒绝不生成可供用户放行的审批请求 |
| `ask` | 等待权限流程得出结果。未获准时不能启动执行器 |
| `allow` | 仍须满足资源、环境与执行前检查 |

判断一个动作在哪一层受限，先看调用者和实际目标，再看执行环境、审批模式与授权范围。拒绝信息要让模型能区分“禁止”和“等待批准”。

## 2. 按目标验证，逐段检查

早期做法把管道和重定向等语法一概挡住。当前 [Bash 硬规则](../../../packages/shell/tool-shell/src/command-rules.ts)检查解析出的每个简单命令。目标能否明确定位、是否越界、是否涉及仓库元数据都会影响结果。输出重定向另有目标校验。解析成功不等于自动获准。

- 删除与移动需要看实际对象。专用删除工具与 Shell 入口策略不同，要分别核验，不能从一个入口推断另一个入口。
- 沙箱允许写入工作区时，工作区内仍可能发生不可逆操作。Git 配置或钩子的变化还可能影响今后的命令，应把后续影响纳入风险判断。
- [Bash 插件](../../../packages/shell/tool-shell/src/plugin.ts)先检查硬拒绝和提权参数，再判断 `full-access`、沙箱和审批。已明确告知并请求沙箱外执行，和沙箱启动失败后擅自改变环境，是两个不同分支。

## 3. 计划与结果分开表达

审批前说明计划中的资源和执行环境。执行后以实际结果为准，未知环境和确定未执行要分开。工具卡片如何显示见[工具预览规范](../../design-docs/tool-system/agent-tool-preview-design-guidelines.md)。

## 自检

1. 复合命令后一段未通过校验时，是否保证前面的部分也不会先启动？
2. 计划环境、实际环境、审批结论和执行结果分别能从哪里查到？
3. 审批等待期间资源变化时，执行前是否重新核验？取消和拒绝后能否确认没有副作用？

来源：`docs/histories/2026-05/20260524-1545-tool-permission-scheduler.md`、`docs/histories/2026-07/20260704-2010-bash-permission-tiers.md`、`docs/histories/2026-07/20260726-0802-fix-bash-delete-approval-environment.md`。
