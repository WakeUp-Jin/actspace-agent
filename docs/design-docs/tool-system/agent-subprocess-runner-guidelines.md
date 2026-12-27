# 子进程执行规范

## 边界

工具可通过 Host 端口运行受控 CLI，例如 Grep/Glob 使用 `rg`，Bash 执行经过权限 admission 的命令。进程创建不能自行绕过 Tool Runtime 的资源、审批和 Host ceiling。

- 使用 `spawn` / `execFile`，命令与 argv 分开；Grep/Glob 不拼接 shell 字符串。
- workspace、canonical path、Session Grant 与 artifact 例外由资源/权限层判定；执行前复验已批准资源。
- runner 处理 timeout、abort、输出上限、退出码和清理；工具层解释命令语义。
- stdout/stderr 必须有界；超限明确标记，不能将输出截断自动视为业务成功。

## Grep/Glob 的 Host 实现

入口为 `packages/fs/tool-fs-search/src/node-ports.ts`。

- Host 按这个顺序找 `rg`：环境变量 `ACTSPACE_RG_PATH`；随包的 `rg`（Windows x64 桌面端是服务目录下的 `bin/rg.exe`，Linux 是可选依赖 `agent-cli-linux-<arch>` 里的 `bin/rg`）；都没有时用 PATH 上的 `rg`。解析在 `packages/host/agent-host/src/node-ports/ripgrep-path.ts`，只做一次。没有版本探测。
- Grep 搜索工作区内的路径时带 `--max-filesize 1M`，超过 1 MiB 的文件会被跳过，结果里不提示。
- 默认 timeout 为 15 秒；stdout/stderr 各保留最多 64,000 字符，截断时结果末尾提示模型用更具体的 pattern、path 或 glob 缩小范围；timeout / abort 发送 SIGTERM。
- exit 1 表示无匹配；其他非零退出按失败处理。ENOENT 返回缺少 ripgrep 的清晰提示。
- Grep 的 pattern 在 `--` 后作为单独参数传入；`glob` 仅是过滤条件。
- Glob 使用 `rg --files`；简单文件名 pattern 补成递归匹配，结果按 mtime 降序、路径次序排序，最多展示 200 项。

## Bash 和 PowerShell 的执行边界

macOS 使用 `/bin/zsh -lc`，Linux 使用 `/bin/bash -lc`，见 `packages/shell/tool-shell/src/shell-path.ts`。Windows 独立使用[PowerShell 插件](agent-windows-shell.md)，不沿用 Bash 的命令解析或前缀授权。

- [脚本执行](agent-script-execution.md)第 2.1 节维护 Bash 引号、重定向和命令分类规则。[权限模型](../execution-safety/agent-tool-permission-model.md)第 16 节说明硬拒绝、沙箱与授权复验。
- 允许转后台的命令默认前台等待 30 秒，超出等待时间转后台，运行上限 30 分钟。子智能体内的命令仅前台执行，默认限时 10 分钟。
- Bash、PowerShell 的命令和外部引擎进程（Codex、Claude Code）启动后降一档调度优先级（`AGENT_COMMAND_NICE`，nice 10），它们再拉起的进程继承这个值。机器空闲时照样全速；CPU 被占满时 Host 和界面先拿到时间片。macOS 上需要启动回执的命令由等待进程收到回执后执行 `/usr/bin/nice`，只补足与目标 nice 值的差额，保留原 PID 和进程组。优先级设置见 `packages/sandbox/sandbox/src/node-ports.ts` 的 `spawnHostProcess` 和 `packages/external-engine/engine-driver/src/process.ts`。
- Bash 的重命令按负载排队（`packages/shell/tool-shell/src/load-gate.ts`），整个 Host 进程共用一条队，不分会话和 Space：
  - 重不重不看命令文本。命令跑着的时候每 3 秒用 `ps` 量一次它整棵进程树的 CPU 和内存，按「命令类别」（去掉开头的 `cd … &&` 和环境变量赋值后的前四个词）记下峰值。峰值到过 2 个核或 1 GiB 的类别算重。没量过的、量出来不重的命令直接启动。
  - 一条重命令要启动时，如果没有别的重命令正在干活（刚启动 30 秒内，或现在用着 1 个核以上），直接启动，不看机器多忙。
  - 有别的重命令正在干活时，空闲的核和可用内存都放得下它上一次的用量（内存另留 1 GiB 和总内存十分之一里大的那个）才启动，否则排队，先到先走。最多等 120 秒，到点照常启动。
  - 排队时调用被取消，返回 `TOOL_ABORTED`，命令不启动。等过 1 秒以上的，结果里加一句 `Waited Ns before starting`，模型不会把等待当成命令慢。
  - 记录只在内存里，Host 重启后重新量。Windows 没有 `ps`，PowerShell 命令不排队。macOS 的可用内存读 `vm_stat`（`os.freemem()` 在 macOS 上只算空闲页）。
- 两种后台命令共享每会话 5 个名额。[后台任务](../collaboration/agent-background-tasks.md)统一维护任务查询、日志上限、通知和停止行为。
- 内存输出预览上限 8,000 字符。较长的前台输出可通过受管产物回读。
- Bash 终止先发 SIGTERM，500ms 后需要时升级 SIGKILL；平台支持时针对进程组发送。

输出事实与 artifact 规则见[工具输出与引用](agent-tool-output-references.md)，权限见[执行安全入口](../execution-safety/README.md)。

## 取消

取消检查必须位于异步路径解析、沙箱准备之后且 spawn 之前，防止准备期间已取消的调用仍创建进程。Bash 前台命令运行中取消，等待进程结束后报告 `TOOL_ABORTED`。取消与转后台同时发生时，已收到取消信号的命令不再登记为新任务。正常非零退出仍报告 `BASH_EXIT_NONZERO`。`blockMs` 到期表示转后台，返回 taskId；不应把它解释为命令执行失败。
