# PowerShell 工具

`@actspace/tool-pwsh` 提供会话插件 `actspace.pwsh-tools` 和 Agent 工具 `pwsh`。包入口有 `.`、`./manifest` 和 `./plugin`。插件可以独立启用，不依赖 Bash 或具体的沙箱后端。

## 可用性和执行

插件挂载时只登记工具，同时在后台开始找解释器，不等结果，所以 Host 就绪不用等 PowerShell 启动。每次调用在审批前等探测结束：通常这时早就探测完了，开机后立刻调用才要等。同时到的调用共用一次探测。调用在等探测时被取消，马上以 `TOOL_ABORTED` 返回，探测继续，结果留给后面的调用。探测结束之后分四种情况：

- **选中了解释器**：用到插件卸载为止，不再探测，因为审批绑定了它。
- **没选上**（一个都没安装，或已安装的都探测失败）：这个结果保留 1 分钟，之后的下一次调用重新探测，并等它结束。
- **探测自己出了意料之外的错误**（不是解释器启动不了或超时）：挂载照常完成，调用以这个错误失败，不报成 PowerShell 不可用。1 分钟后的下一次调用同样重新探测。
- **探测结束前插件已经卸载**：卸载会停掉探测。正在启动的那个 PowerShell 被结束，剩下的候选不再试，也不创建执行器；在等探测的调用以 `CAPABILITY_UNAVAILABLE` 被拒绝，不去请求审批。卸载不等它启动完或超时，最多等到它被结束。Host 退出时会卸载插件，所以 Host 退出也一样。

探测先检查 PowerShell 7 的安装目录和 PATH 中的绝对路径，再检查系统自带的 Windows PowerShell 5.1。版本探测是把解释器真的启动一次，每个最多等 20 秒：Windows PowerShell 5.1 开机后第一次启动最慢，空闲的机器上约 2 秒，磁盘忙时实测到 10 秒，之后每次不到 1 秒。在 Host 里，挂载插件之前 Host 自己已经启动过 Windows PowerShell 5.1（检查管理目录的权限、查进程启动时间），所以选中它时探测通常只要 0.15～0.3 秒；时限仍按第一次启动定。版本探测通过后还要核对 PowerShell 7 同目录的运行时文件，跳过不完整的 shim。已安装的解释器启动不了或超时，算探测失败，接着看下一个。若因此改选其他解释器，探测结果的 `fallbackReason` 记录原因。审批信息包含实际版本，工具描述保持固定。没有进程权限或执行端为 macOS / Linux 时隐藏 `pwsh`。Windows 有进程权限时，即使缺少解释器也保持工具清单和脚本提示稳定，调用返回 `CAPABILITY_UNAVAILABLE`：一个都没安装时给安装建议；有已安装的解释器探测失败、最后一个都没选上时，写明是哪个解释器、失败原因是什么，并提示一分钟后再试，不给安装建议。

调用需传入 `command` 和 `intent`，可指定工作区内的目录 `cwd`。每次执行启动一个无配置、非交互的 PowerShell 进程。多行命令以单个参数传入，按 UTF-8 处理输出。Host 通过 `ProcessHostGrant` 提供会话脚本目录 `<主目录>/tmp/scripts/<sessionId>/`，`TEMP`、`TMP`、`TMPDIR` 和 `ACTSPACE_SCRATCH` 都指向该目录（AppContainer 内指向其隔离副本），有随包 Python 时还提供 `$env:ACTSPACE_PYTHON`。

## 审批和隔离

CLI 用 `--sandbox-inherited` 标明运行环境已隔离时，前台命令摘要按执行结果标记 `sandboxed=false, sandbox=inherited`，和 Bash 一样区分外层隔离与本次新建的工具沙箱。

`pwsh` 有独立权限域，不复用命令前缀授权。默认模式逐条审批。审批绑定命令、解释器、规范化工作目录和隔离状态，执行前再核验。解释器被替换、沙箱准备失败和命令退出失败均直接报错，不会更换解释器重试。

主动申请在沙箱外执行时，需要同时提供 `sandbox_permissions: "require_escalated"` 和 `justification`。沙箱不可用时，审批会明确说明将在沙箱外运行。完全访问模式沿用 Host 策略。命令检查会拒绝一些常见的删除、动态求值和文件重定向写法，实际隔离能力由 Host 探测的沙箱决定。

## 后台任务

`blockMs` 默认 30 秒，设为 0 可立即转后台。两种 Shell 共用每个会话最多 5 个运行中的后台命令这一限制。子智能体仅前台执行，最长 10 分钟。后台任务使用 Host 的 `task_output` 和 `task_stop`，`notifyOnOutput` 在工作线程中匹配输出行。

前台长输出通过附件提供。后台日志存放在会话的 `pwsh-log` 目录，按字节偏移续读。单条输出超过 5 × 1024² 个字符会终止命令，后台命令结束时按 50 MiB 总容量清理旧日志。卸载插件会停止该插件启动的进程，会话脚本目录由 Host 保留和定期清理。

## 验证

在仓库根目录执行 `pnpm --filter @actspace/tool-pwsh test`。所有平台运行契约测试；探测的时机、重试、卸载和取消用替换掉的探测结果测（`src/test/probe.test.ts`），不启动 PowerShell。Windows 额外覆盖原生 PowerShell 的中文、引号、退出码、后台输出、取消和进程清理，以及取消探测时那个还没回答的 PowerShell 确实被结束。本地未安装 PowerShell 7 时跳过其原生用例，Windows CI 要求 7 和 5.1 均可用。

参见[Windows 命令执行与 PowerShell 插件](../../../docs/design-docs/tool-system/agent-windows-shell.md)和[后台任务](../../../docs/design-docs/collaboration/agent-background-tasks.md)。
