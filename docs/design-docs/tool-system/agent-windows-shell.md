# Windows 命令执行与 PowerShell 插件

本文规定 Windows 上用哪个命令工具、`pwsh` 插件的边界和审批。沙箱后端的能力和限制见[沙箱设计](../execution-safety/agent-沙箱设计.md)第 5.3 节和 `packages/sandbox/` 下各包的 README，Bash 的行为见[子进程执行规范](agent-subprocess-runner-guidelines.md)。

## 谁决定用哪个 Shell

由实际运行命令的 Host 探测解释器并发布工具清单。Mac 上的桌面端连接 Windows Host 时，模型按 Windows 的清单调用工具。反过来，从 Windows 连接 Linux Host，模型继续使用 Linux 的 Bash。客户端不根据自身系统替换工具名或改写命令。

| 执行端 | 默认工具 | 解释器选择 |
| --- | --- | --- |
| Windows | `pwsh` | 优先运行时完整的 PowerShell 7，未安装或只有不完整的 shim 时使用 Windows PowerShell 5.1。实际版本显示在审批预览里 |
| macOS | `bash` | `/bin/zsh -lc` |
| Linux | `bash` | `/bin/bash -lc` |

Windows 只注册 `pwsh`。即使已安装 Git for Windows，默认会话也不探测 Git Bash 或注册 `bash`。Bash 插件在 Windows 上提供空的 `tools.shell-tools` 服务，供调用方读取。具有进程权限的 Windows Host 按插件开关、工具设置和模式列出 `pwsh`。解释器升级、回退或缺失都不改变工具定义和脚本提示。两个版本都不可用时，调用返回 `CAPABILITY_UNAVAILABLE`：都没安装时给安装建议；已安装但探测失败（启动不了，或 20 秒内没有报出版本）时，写明是哪个解释器和失败原因，不给安装建议。插件挂载时在后台开始探测，不等结果，Host 就绪不等它；调用在审批前等探测结束，所以解释器选择仍在审批前完成。选中的解释器用到插件卸载，没选上的结果保留 1 分钟，之后的下一次调用重新探测。探测可以取消：卸载插件（Host 退出时也会卸载）会结束正在启动的那个 PowerShell，剩下的候选不再试；调用在等探测时被取消，马上返回，探测继续。PowerShell 7 版本通过后还会核验同目录的 `pwsh.dll`、`pwsh.runtimeconfig.json`、`pwsh.deps.json` 和 `System.Management.Automation.dll`。跳过不完整安装或探测失败的解释器后，选中结果的 `fallbackReason` 会记录原因。选定的解释器启动失败、命令报错或执行超时，都不能换解释器重试。

## 插件与进程边界

`packages/shell/tool-pwsh` 提供独立会话插件 `@actspace/tool-pwsh`，在 Runtime 的插件清单中登记，工具名为 `pwsh`。和 `bash` 一样只在 Agent 模式可见，Chat 和 Plan 都不能启动命令。插件负责 PowerShell 的参数、语法、审批和结果解释，依赖通用进程端口与 `sandbox` 服务。Windows 隔离由 `@actspace/sandbox-windows` 和 `@actspace/sandbox-appcontainer` 两个独立插件提供。两个 Shell 都不直接依赖具体后端。

工作目录按执行端的工作区解析。审批前确定解释器绝对路径与版本，执行时复核。工具名固定为 `pwsh`，实际版本只在审批预览等运行信息里说明。两个插件不能互相导入，也不共享命令解析器或前缀授权。代码依赖检查和单独挂载测试都要覆盖这一点。

每次 PowerShell 调用运行新的非交互进程，不加载用户配置。命令作为单独参数交给已选解释器，保留引号、换行和中文。标准输出和错误输出按 UTF-8 处理，分别记录启动失败、执行错误、退出码、超时和取消。输出上限和回读规则见[工具输出与引用](agent-tool-output-references.md)。

`tools.shell-tools` 由 Bash 插件独占。两个插件都需要的临时目录、子会话共享、进程生命周期和随包 Python 信息放在通用 `ProcessHostGrant` 的共享资源里，由 Host 在各自生命周期内管理。`agent-factory-plugin` 从这个公共入口读取脚本提示所需的事实。`pwsh` 不注入 `tools.shell-tools`，也不依赖它的注册顺序。单独启用 `pwsh` 时，工具侧将 `TEMP`、`TMP`、`TMPDIR` 和 `ACTSPACE_SCRATCH` 都指向[会话脚本目录](agent-script-execution.md)，有随包 Python 时还会提供 `$env:ACTSPACE_PYTHON`。实际子进程能得到的变量受隔离后端限制。卸载任一插件只释放自己的任务，最后一个使用者退出后释放公共资源，保留会话脚本目录供定期清理。

## 本地与远程审批

`pwsh` 使用独立权限域和 PowerShell 语法规则。没有可复用的命令前缀授权，也不匹配 Bash 的授权。审批绑定工具、实际解释器、命令、规范化工作目录与隔离状态。任一项改变都必须重新评估。模型主动申请在沙箱外执行时必须同时带上 `sandbox_permissions` 和 `justification`，同一次审批只覆盖这一条命令。拒绝、撤销或者启动前取消时，不得创建进程。CLI 无交互审批能力时返回 `APPROVAL_REQUIRED`。

按[沙箱设计](../execution-safety/agent-沙箱设计.md)检查所需能力。能力不足时明确说明原因，沙箱外执行要单独评估。已批准在沙箱内执行的命令，若准备失败，直接返回失败，禁止静默转为普通进程。远程调用沿用 `remote_hand` 审批链，在审批卡显示执行端、工具、命令预览、意图和申请理由，继续遵守预览长度和脱敏约束。

## Windows 沙箱后端

有两个后端：`windows`（Microsoft ProcessContainer，优先级 100）和 `appcontainer`（离线、用工作区副本，只支持 `pwsh`，优先级 50）。能力、限制和写回规则见[沙箱设计](../execution-safety/agent-沙箱设计.md)第 5.3 节、[sandbox-windows](../../../packages/sandbox/sandbox-windows/README.md) 和 [sandbox-appcontainer](../../../packages/sandbox/sandbox-appcontainer/README.md)。和命令工具有关的几条：

- Windows 10 和 11 的 x64 Host 都先探测 ProcessContainer。并发的选择共用同一次探测。成功的结果保留到后端注销；失败或异常后冷却 60 秒，之后的下一次选择重新探测。
- 优先级只参与启动前的选择。选中的后端准备失败时命令不执行，不换后端，也不转到沙箱外。
- 审批和执行都按 `pwsh` 查询能力，通用的 `sandbox.status()` 不足以判断某个工具能否隔离运行。必需能力由[策略](../../../packages/sandbox/sandbox/src/policy.ts)算出，[选择器](../../../packages/sandbox/sandbox/src/select.ts)要求它们全部是 `full`；只有写入限制的后端满足不了默认工具策略。不得为了让某个平台通过而改全局策略。
- 没有可用后端时，默认模式必须展示沙箱外执行的提示，只允许本次明确审批。
- 原生程序的位置：桌面启动器提供 `ACTSPACE_WINDOWS_SANDBOX_PATH`；直接运行包内服务时，CLI 按自身安装目录定位 `resources/app/sandbox-components/win32-x64`；开发构建读仓库的 `dist/sandbox-components/win32-x64`。不搜索用户工作区或 PATH。
- 在 AppContainer 里运行随包 Python，命令里要明确写出 `actspace-python` 或 `$env:ACTSPACE_PYTHON`。子进程用独立的用户目录和受限的 `PATH`，不继承用户的工具路径，依赖原始绝对路径、用户安装的工具、Git 元数据或联网的命令可能跑不了，命令应优先用相对路径。
- `pwsh` 根据 `facts.writeback` 在前台结果和后台终态摘要里报告副本的写回情况：跳过的条目、整棵跳过的生成目录、没有写回的删除和重命名（「原路径 → 新路径」），最多列 10 项并注明省略的数量。命令非零退出、被信号终止、超时或取消时，提示副本改动已丢弃、工作区没有变。写回失败时逆序恢复本次的修改，并报告没能恢复的路径。
- 插件能注册和受隔离的命令能运行要分别验证，前者不能代替后者。

## 后台任务

Windows x64 构建时用系统 .NET Framework 编译 `@actspace/sandbox` 的 `actspace-job.exe`，随包放在服务依赖中。登记完成后，监督进程先加入 [Windows 作业对象](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)，再启动已选择的命令。取消或超时时，关闭监督进程会同时结束作业内的子进程，避免启动和停止同时发生时遗漏后创建的进程。没有作业对象时，Host 异步执行 `taskkill`，最多等待 5 秒，失败后尝试终止直属子进程。探测和命令清理会等待该操作完成。正常退出允许显式启动的后台服务继续运行。这里仅处理进程生命周期，审批、隔离后端和写回条件保持不变。

任务登记、查询、日志、通知和停止复用 Host 的[后台任务](../collaboration/agent-background-tasks.md)，PowerShell 任务的 `kind` 是 `pwsh`，和 Bash 任务共享会话的并发上限。会话里已有的 `bash`、`agent` 事件和 Bash 日志原样读取。历史卡片不因为查看的机器上没有对应解释器而丢失。

## 验证

- 跨平台单元测试覆盖按 Host 选择工具、版本缺失、模式可见性、权限域隔离、远程审批预览和进程启动失败后不重试。`scripts/test/platform.test.mjs` 同时加载两种命令插件，确认 Windows 只注册 PowerShell。
- 原生集成测试在 Windows 普通用户下分别验证 PowerShell 7 和 5.1。测试要检查命令的真实输出、调用次数和退出后的进程状态，不能只检查工具注册成功。
- 原生隔离按后端单独验证：MXC 设 `ACTSPACE_TEST_WINDOWS_SANDBOX=1`，AppContainer 设 `ACTSPACE_TEST_APPCONTAINER=1`，再跑对应包的测试。只有插件注册、探测结果或工作区单测通过，不算完成原生验收。
