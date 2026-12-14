# Windows 命令执行与 PowerShell 插件

> v0.2.0 目标设计，尚未实现。当前 Bash 行为见[子进程执行规范](agent-subprocess-runner-guidelines.md)。

## 谁决定用哪个 Shell

由实际运行命令的 Host 探测解释器并发布工具清单。Mac 上的桌面端连接 Windows Host 时，模型按 Windows 的清单调用工具。反过来，从 Windows 连接 Linux Host，模型继续使用 Linux 的 Bash。客户端不根据自身系统替换工具名或改写命令。

| 执行端 | 默认工具 | 解释器选择 |
| --- | --- | --- |
| Windows | `pwsh` | 优先 PowerShell 7，未安装时使用 Windows PowerShell 5.1，并在工具说明里标明实际版本 |
| macOS | `bash` | 保留现有 `/bin/zsh -lc` |
| Linux | `bash` | 保留现有 `/bin/bash -lc` |

Windows 探测到 Git Bash 时，额外提供 `bash`，仅处理明确调用它的命令。缺少 Git Bash 时隐藏 `bash`，不影响 PowerShell 和文件工具。两个 PowerShell 版本都不可用时隐藏 `pwsh`，报告缺失和安装建议，其他工具仍然可用。若旧会话或远程调用引用了缺失的工具，返回能力不可用。解释器选择在审批前完成。选定的解释器启动失败、命令报错或执行超时，都不能换解释器重试。

## 插件与进程边界

`packages/shell/tool-pwsh` 提供独立会话插件 `@actspace/tool-pwsh`，在 Runtime 的插件清单中登记，工具名为 `pwsh`。和 `bash` 一样只在 Agent 模式可见，Chat 和 Plan 都不能启动命令。插件负责 PowerShell 的参数、语法、审批和结果解释，依赖通用进程端口与 `sandbox` 服务。Windows 隔离由独立的 `@actspace/sandbox-windows` 提供，两个 Shell 都不直接依赖具体后端。

`pwsh` 接收 `command`、`intent`、可选的 `cwd`、`blockMs` 和输出订阅。工作目录按执行端的工作区解析。审批前确定解释器绝对路径与版本，执行时复核。工具名固定为 `pwsh`，实际使用 5.1 时由工具描述和审批预览说明。两个插件不能互相导入，也不共享命令解析器或前缀授权。代码依赖检查和单独挂载测试都要覆盖这一点。

每次 PowerShell 调用运行新的非交互进程，不加载用户配置。命令作为单独参数交给已选解释器，保留引号、换行和中文。标准输出和错误输出按 UTF-8 处理，分别记录启动失败、执行错误、退出码、超时和取消。输出沿用[现有上限与附件回读规则](agent-tool-output-references.md)。

`tools.shell-tools` 继续由 Bash 插件独占。将两个插件都需要的临时目录、子会话共享、进程生命周期和随包 Python 信息放在通用 `ProcessHostGrant` 的共享资源中，由 Host 在各自生命周期内管理。`agent-factory-plugin` 从这个公共入口读取脚本提示所需的事实。`pwsh` 不注入 `tools.shell-tools`，也不依赖它的注册顺序。单独启用 `pwsh` 时，`$env:ACTSPACE_SCRATCH` 可用，有随包 Python 时提供 `$env:ACTSPACE_PYTHON`。卸载任一插件只释放自己的任务，最后一个使用者退出后清理公共资源。

## 本地与远程审批

`pwsh` 使用独立权限域和 PowerShell 语法规则。首版不提供可复用的命令前缀授权，也不匹配 Bash 的历史授权。审批绑定工具、实际解释器、命令、规范化工作目录与隔离状态。任一项改变都必须重新评估。模型主动申请在沙箱外执行时必须同时带上 `sandbox_permissions` 和 `justification`，同一次审批只覆盖这一条命令。拒绝、撤销或者启动前取消时，不得创建进程。CLI 无交互审批能力时遵循已有 `APPROVAL_REQUIRED` 约定。

按[沙箱设计](../execution-safety/agent-沙箱设计.md)检查所需能力。能力不足时明确说明原因，按既有规则单独评估沙箱外执行。已批准在沙箱内执行的命令，若准备失败，直接返回失败，禁止静默转为普通进程。远程调用沿用 `remote_hand` 审批链，在审批卡显示执行端、工具、命令预览、意图和申请理由，继续遵守预览长度和脱敏约束。

## Windows 沙箱后端

`@actspace/sandbox-windows` 在 Windows Host 上通过现有 `sandbox.register` 注册，卸载时注销。其他平台不加载其原生依赖。后端只实现 `SandboxBackend` 的能力探测和启动准备，使用通用 Host 端口托管进程。后端不识别 PowerShell 语法，不拥有模型工具和审批界面。

以 [策略](../../../packages/sandbox/sandbox/src/policy.ts) 计算的必需能力为准。[选择器](../../../packages/sandbox/sandbox/src/select.ts) 要求这些能力全部为 `full`。按实际支持程度分别报告写入范围、禁止读取、禁止写入、子进程继承及策略另行要求的网络限制。仅有写入限制的后端不能满足默认工具策略。若普通账户实测无法满足，记录缺失项并保留不可用状态。不得修改全局策略来使单个平台通过。插件能注册和受隔离的命令能运行要分别验证，前者不能替代后者。验证使用一次性测试目录和合成数据。

## 后台任务与旧会话

复用 Host 的[后台任务登记表](../collaboration/agent-background-tasks.md)。允许转后台的调用在 `blockMs` 到期后返回任务 ID，子智能体的前台限制保持不变。新 PowerShell 任务的 `kind` 为 `pwsh`，同步扩展共享事件类型、Journal 校验、恢复逻辑和客户端展示。原有 `bash`、`agent` 事件及 Bash 日志原样读取，无需迁移。

`task_list`、`task_output` 和 `task_stop` 统一处理两类命令。两种命令共享会话的并发上限，按会话隔离输出和停止权限，增量读取按字节偏移续读。停止后清理子进程，不再重复投递完成通知。重启恢复只读已有记录，不重放命令。

例如，用户在 Mac 上查看 Windows Host 执行的后台命令。实时消息和重新打开会话后的历史卡片都应显示 PowerShell、同一个任务 ID 和相同的终态。若该会话还留有早期的 Bash 任务，两类任务按各自的 ID 展示。对已清理的日志沿用现有过期提示，不因当前机器缺少解释器而丢失历史。

## 两层回归验证

- **跨平台单元测试**覆盖按 Host 选择工具、版本缺失、模式可见性、权限域隔离、远程审批预览、新旧事件解码和进程启动失败后不重试。
- **原生集成测试**在 Windows 普通用户下分别验证 PowerShell 7、5.1 和可选 Git Bash，覆盖中文与空格路径、随包 Python、前后台取消、退出清理和重启恢复。macOS 与 Linux 运行同一组命令生命周期测试，确认原有解释器与审批行为不变。测试要检查命令的真实输出、调用次数和退出后的进程状态，避免只检查工具注册成功。

插件划分参考 DeepSeek Harness 的 [Shell 组合](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/shell/README.md)、[PowerShell 执行器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/shell/pwsh-local/README.md)和 [Windows 沙箱](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sandbox/sandbox-windows-acl/README.md)。
