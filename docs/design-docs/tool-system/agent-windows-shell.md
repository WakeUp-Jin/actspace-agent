# Windows 命令执行与 PowerShell 插件

> Windows 工具和后端的验收分开记录。此页描述选择策略和使用限制。Windows 10 与 11 的原生隔离结果需按后端和系统版本分别验证。当前 Bash 行为见[子进程执行规范](agent-subprocess-runner-guidelines.md)。

## 谁决定用哪个 Shell

由实际运行命令的 Host 探测解释器并发布工具清单。Mac 上的桌面端连接 Windows Host 时，模型按 Windows 的清单调用工具。反过来，从 Windows 连接 Linux Host，模型继续使用 Linux 的 Bash。客户端不根据自身系统替换工具名或改写命令。

| 执行端 | 默认工具 | 解释器选择 |
| --- | --- | --- |
| Windows | `pwsh` | 优先运行时完整的 PowerShell 7，未安装或只有不完整的 shim 时使用 Windows PowerShell 5.1。实际版本显示在审批预览里 |
| macOS | `bash` | 保留现有 `/bin/zsh -lc` |
| Linux | `bash` | 保留现有 `/bin/bash -lc` |

Windows 只注册 `pwsh`。即使已安装 Git for Windows，默认会话也不探测 Git Bash 或注册 `bash`。命令插件保留空的 `tools.shell-tools` 服务供现有调用方读取。具有进程权限的 Windows Host 按插件开关、工具设置和模式列出 `pwsh`。解释器升级、回退或缺失都不改变工具定义和脚本提示。两个版本都不可用时，调用返回 `CAPABILITY_UNAVAILABLE`：都没安装时给安装建议；已安装但探测失败（启动不了，或 20 秒内没有报出版本）时，写明是哪个解释器和失败原因，不给安装建议。插件挂载时在后台开始探测，不等结果，Host 就绪不等它；调用在审批前等探测结束，所以解释器选择仍在审批前完成。选中的解释器用到插件卸载，没选上的结果保留 1 分钟，之后的下一次调用重新探测。探测可以取消：卸载插件（Host 退出时也会卸载）会结束正在启动的那个 PowerShell，剩下的候选不再试；调用在等探测时被取消，马上返回，探测继续。PowerShell 7 版本通过后还会核验同目录的 `pwsh.dll`、`pwsh.runtimeconfig.json`、`pwsh.deps.json` 和 `System.Management.Automation.dll`。跳过不完整安装或探测失败的解释器后，选中结果的 `fallbackReason` 会记录原因。选定的解释器启动失败、命令报错或执行超时，都不能换解释器重试。

## 插件与进程边界

`packages/shell/tool-pwsh` 提供独立会话插件 `@actspace/tool-pwsh`，在 Runtime 的插件清单中登记，工具名为 `pwsh`。和 `bash` 一样只在 Agent 模式可见，Chat 和 Plan 都不能启动命令。插件负责 PowerShell 的参数、语法、审批和结果解释，依赖通用进程端口与 `sandbox` 服务。Windows 隔离由 `@actspace/sandbox-windows` 和 `@actspace/sandbox-appcontainer` 两个独立插件提供。两个 Shell 都不直接依赖具体后端。

`pwsh` 接收 `command`、`intent`、可选的 `cwd`、`blockMs` 和输出订阅。工作目录按执行端的工作区解析。审批前确定解释器绝对路径与版本，执行时复核。工具名固定为 `pwsh`，实际版本只在审批预览等运行信息里说明。两个插件不能互相导入，也不共享命令解析器或前缀授权。代码依赖检查和单独挂载测试都要覆盖这一点。

每次 PowerShell 调用运行新的非交互进程，不加载用户配置。命令作为单独参数交给已选解释器，保留引号、换行和中文。标准输出和错误输出按 UTF-8 处理，分别记录启动失败、执行错误、退出码、超时和取消。输出沿用[现有上限与附件回读规则](agent-tool-output-references.md)。

`tools.shell-tools` 继续由 Bash 插件独占。将两个插件都需要的临时目录、子会话共享、进程生命周期和随包 Python 信息放在通用 `ProcessHostGrant` 的共享资源中，由 Host 在各自生命周期内管理。`agent-factory-plugin` 从这个公共入口读取脚本提示所需的事实。`pwsh` 不注入 `tools.shell-tools`，也不依赖它的注册顺序。单独启用 `pwsh` 时，工具侧将 `TEMP`、`TMP`、`TMPDIR` 和 `ACTSPACE_SCRATCH` 都指向[会话脚本目录](agent-script-execution.md)，有随包 Python 时还会提供 `$env:ACTSPACE_PYTHON`。实际子进程能得到的变量受隔离后端限制。卸载任一插件只释放自己的任务，最后一个使用者退出后释放公共资源，保留会话脚本目录供定期清理。

## 本地与远程审批

`pwsh` 使用独立权限域和 PowerShell 语法规则。首版不提供可复用的命令前缀授权，也不匹配 Bash 的历史授权。审批绑定工具、实际解释器、命令、规范化工作目录与隔离状态。任一项改变都必须重新评估。模型主动申请在沙箱外执行时必须同时带上 `sandbox_permissions` 和 `justification`，同一次审批只覆盖这一条命令。拒绝、撤销或者启动前取消时，不得创建进程。CLI 无交互审批能力时遵循已有 `APPROVAL_REQUIRED` 约定。

按[沙箱设计](../execution-safety/agent-沙箱设计.md)检查所需能力。能力不足时明确说明原因，按既有规则单独评估沙箱外执行。已批准在沙箱内执行的命令，若准备失败，直接返回失败，禁止静默转为普通进程。远程调用沿用 `remote_hand` 审批链，在审批卡显示执行端、工具、命令预览、意图和申请理由，继续遵守预览长度和脱敏约束。

## Windows 沙箱后端

Windows 10 和 11 的 x64 Host 都先探测 Microsoft ProcessContainer。并发选择共享同一次探测。成功结果保留到后端注销，失败或异常后冷却 60 秒，期满后下次选择时重新探测。两个 Windows 插件通过 `sandbox.register` 注册，卸载时注销。macOS 和 Linux 不加载其原生程序。由通用 Host 端口托管进程，工具和审批界面各自独立。

| 后端 | 优先级 | 使用条件和限制 |
| --- | --- | --- |
| [`windows`](../../../packages/sandbox/sandbox-windows/README.md) | 100 | 随包 MXC 工具检测到系统支持 ProcessContainer 和策略所需的路径禁令。默认命令工具为 PowerShell。 |
| [`appcontainer`](../../../packages/sandbox/sandbox-appcontainer/README.md) | 50 | 高优先级后端无法满足所需能力时再评估。只支持 `pwsh` 的 PowerShell 7 和 Windows PowerShell 5.1。使用临时工作区副本，禁用网络。 |

优先级只参与启动前的选择。选中的后端若准备失败，命令不执行。Windows 审批和执行均按 `pwsh` 查询能力。通用的 `sandbox.status()` 不足以判断某个工具能否隔离运行。没有可用后端时，默认模式必须展示沙箱外执行提示，只允许本次明确审批。

以 [策略](../../../packages/sandbox/sandbox/src/policy.ts) 计算的必需能力为准。[选择器](../../../packages/sandbox/sandbox/src/select.ts) 要求这些能力全部为 `full`。按实际支持程度分别报告写入范围、禁止读取、禁止写入、子进程继承及策略另行要求的网络限制。仅有写入限制的后端不能满足默认工具策略。若普通账户实测无法满足，记录缺失项并保留不可用状态。不得修改全局策略来使单个平台通过。插件能注册和受隔离的命令能运行要分别验证，前者不能替代后者。验证使用一次性测试目录和合成数据。

桌面启动器提供 `ACTSPACE_WINDOWS_SANDBOX_PATH`。直接运行包内服务时，CLI 按自身安装目录定位 `resources/app/sandbox-components/win32-x64`。开发构建从仓库的 `dist/sandbox-components/win32-x64` 读取，不搜索用户工作区或 PATH。

### Microsoft ProcessContainer

打包脚本从固定版本的 Microsoft MXC SDK 提取 `wxc-exec.exe` 和许可文件，校验归档及程序摘要。后端在启动前重新验证程序，并对本次策略做能力探测。只使用支持相应拒绝路径规则的 ProcessContainer。Windows 上的写入禁令会收紧为读写禁令，依赖读取受保护 Git 配置的命令可能因此失败。网络白名单以及资源限额等未支持策略会被拒绝。本次 Windows 10 主机上的探测结果是 ProcessContainer 不可用，该结果只覆盖此后端的拒绝分支。

### AppContainer 的工作区副本

后端为工作区和 `$env:ACTSPACE_SCRATCH` 各建一份临时副本，保留 `cwd` 相对位置。命令应优先使用相对路径。源工作区的 `.git`、禁止读取和禁止写入的路径均不复制。副本中的 `.git` 只保留受保护的空占位结构。AppContainer 子进程使用独立的用户目录和受限的 `PATH`，不继承用户的工具路径和 Host 的 `ACTSPACE_PYTHON`。依赖原始绝对路径、用户安装的工具、Git 元数据或联网的命令可能无法运行。

运行随包 Python 时，命令里应明确写出 `actspace-python` 或 `$env:ACTSPACE_PYTHON`。Host 把已解析的入口交给沙箱端口。AppContainer 插件按需准备核心运行时的只读副本，原生组件只给当前命令提供副本中的入口，不传递可选数据扩展层。准备失败时终止，非零退出时丢弃工作区更改。限制见[AppContainer 运行约定](../../../packages/sandbox/sandbox-appcontainer/README.md)。

副本只支持本地普通文件和目录，跳过源硬链接和常见依赖、构建目录，遇到其他链接、特殊文件或超出[快照上限](../../../packages/sandbox/sandbox-appcontainer/README.md)时拒绝准备。命令成功退出后才同步新增和修改的普通文件，原文件在此期间被改动会触发冲突。删除、重命名和新建空目录不写回，其他新增和修改仍须通过双树预检。按副本身份识别的改名保留原路径，跳过新路径及改名目录下的内容。复制后删除会视作一次新增和一次删除。后台命令运行期间，外部编辑器看不到副本中的变化。

`pwsh` 根据 `facts.writeback` 在前台结果和后台终态摘要中报告写回情况。无法排除短名别名风险的条目单独跳过并报告。生成目录整棵跳过、不计入快照条目数，按目录列出。删除列出原路径，重命名列出「原路径 → 新路径」，最多显示 10 项并注明省略数量。命令非零退出、信号终止、超时或取消时，提示副本改动已丢弃、工作区未改变。写回失败时逆序恢复本次修改、删除本次创建的文件和空目录，沿用清理错误报告失败及未能恢复的路径。

### Host 数据目录

Windows 本地 Host 的管理目录由当前账户创建并校验所有权及访问控制列表。已有目录的权限不符合要求时停止启动，不修改用户已有目录权限。文件仍执行同步写入。Windows 不对目录句柄执行 POSIX 目录同步，Unix 保留原有同步路径。

## 后台任务与旧会话

Windows x64 构建时用系统 .NET Framework 编译 `@actspace/sandbox` 的 `actspace-job.exe`，随包放在服务依赖中。登记完成后，监督进程先加入 [Windows 作业对象](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)，再启动已选择的命令。取消或超时时，关闭监督进程会同时结束作业内的子进程，避免启动和停止同时发生时遗漏后创建的进程。没有作业对象时，Host 异步执行 `taskkill`，最多等待 5 秒，失败后尝试终止直属子进程。探测和命令清理会等待该操作完成。正常退出允许显式启动的后台服务继续运行。这里仅处理进程生命周期，审批、隔离后端和写回条件保持不变。

复用 Host 的[后台任务登记表](../collaboration/agent-background-tasks.md)。允许转后台的调用在 `blockMs` 到期后返回任务 ID，子智能体的前台限制保持不变。新 PowerShell 任务的 `kind` 为 `pwsh`，同步扩展共享事件类型、Journal 校验、恢复逻辑和客户端展示。原有 `bash`、`agent` 事件及 Bash 日志原样读取，无需迁移。

`task_list`、`task_output` 和 `task_stop` 统一处理两类命令。两种命令共享会话的并发上限，按会话隔离输出和停止权限，增量读取按字节偏移续读。停止后清理子进程，不再重复投递完成通知。重启恢复只读已有记录，不重放命令。

例如，用户在 Mac 上查看 Windows Host 执行的后台命令。实时消息和重新打开会话后的历史卡片都应显示 PowerShell、同一个任务 ID 和相同的终态。若该会话还留有早期的 Bash 任务，两类任务按各自的 ID 展示。对已清理的日志沿用现有过期提示，不因当前机器缺少解释器而丢失历史。

## 两层回归验证

- **跨平台单元测试**覆盖按 Host 选择工具、版本缺失、模式可见性、权限域隔离、远程审批预览、新旧事件解码和进程启动失败后不重试。
- **原生集成测试**在 Windows 普通用户下分别验证 PowerShell 7 和 5.1，覆盖中文与空格路径、随包 Python、前后台取消、退出清理和重启恢复。macOS 与 Linux 运行同一组命令生命周期测试，确认原有解释器与审批行为不变。测试要检查命令的真实输出、调用次数和退出后的进程状态，避免只检查工具注册成功。

Windows 原生隔离还需按后端单独验证。`scripts/test/platform.test.mjs` 同时加载两种命令插件，确认只注册 PowerShell。使用临时工作区及程序模拟的一次性审批，核对拒绝不执行、中文子目录读写、授权不复用、退出码与实际隔离状态。为 MXC 设置 `ACTSPACE_TEST_WINDOWS_SANDBOX=1`，为 AppContainer 设置 `ACTSPACE_TEST_APPCONTAINER=1` 后分别运行对应包测试。AppContainer 还要检查离线约束、工作区回写、冲突和未成功退出时丢弃更改。仅有插件注册、探测结果或工作区单测通过不足以完成原生验收。

插件划分参考 DeepSeek Harness 的 [Shell 组合](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/shell/README.md)、[PowerShell 执行器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/shell/pwsh-local/README.md)和 [Windows 沙箱](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sandbox/sandbox-windows-acl/README.md)。
