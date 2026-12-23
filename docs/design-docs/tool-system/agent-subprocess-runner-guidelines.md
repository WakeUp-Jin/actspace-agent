# 子进程执行规范

## 边界

工具可通过 Host 端口运行受控 CLI，例如 Grep/Glob 使用 `rg`，Bash 执行经过权限 admission 的命令。进程创建不能自行绕过 Tool Runtime 的资源、审批和 Host ceiling。

- 使用 `spawn` / `execFile`，命令与 argv 分开；Grep/Glob 不拼接 shell 字符串。
- workspace、canonical path、Session Grant 与 artifact 例外由资源/权限层判定；执行前复验已批准资源。
- runner 处理 timeout、abort、输出上限、退出码和清理；工具层解释命令语义。
- stdout/stderr 必须有界；超限明确标记，不能将输出截断自动视为业务成功。

## 当前 Grep/Glob Host 实现

入口为 `packages/fs/tool-fs-search/src/node-ports.ts`。

- 使用显式 `ripgrepPath`；未提供时通过 PATH 启动 `rg`。
- 当前没有 `ACTSPACE_RG_PATH` 自动解析、版本探测或 bundled `@vscode/ripgrep` fallback。
- 默认 timeout 为 15 秒；stdout/stderr 各保留最多 64,000 字符，截断时结果末尾提示模型用更具体的 pattern、path 或 glob 缩小范围；timeout / abort 发送 SIGTERM。
- exit 1 表示无匹配；其他非零退出按失败处理。ENOENT 返回缺少 ripgrep 的清晰提示。
- Grep 的 pattern 在 `--` 后作为单独参数传入；`glob` 仅是过滤条件。
- Glob 使用 `rg --files`；简单文件名 pattern 补成递归匹配，结果按 mtime 降序、路径次序排序，最多展示 200 项。

## Bash 和 PowerShell 的执行边界

macOS 使用 `/bin/zsh -lc`，Linux 使用 `/bin/bash -lc`，见 `packages/shell/tool-shell/src/shell-path.ts`。Windows 独立使用[PowerShell 插件](agent-windows-shell.md)，不沿用 Bash 的命令解析或前缀授权。

- [脚本执行](agent-script-execution.md)第 2.1 节维护 Bash 引号、重定向和命令分类规则。[权限模型](../execution-safety/agent-tool-permission-model.md)第 16 节说明硬拒绝、沙箱与授权复验。
- 允许转后台的命令默认前台等待 30 秒，超出等待时间转后台，运行上限 30 分钟。子智能体内的命令仅前台执行，默认限时 10 分钟。
- 两种后台命令共享每会话 5 个名额。[后台任务](../collaboration/agent-background-tasks.md)统一维护任务查询、日志上限、通知和停止行为。
- 内存输出预览上限 8,000 字符。较长的前台输出可通过受管产物回读。
- Bash 终止先发 SIGTERM，500ms 后需要时升级 SIGKILL；平台支持时针对进程组发送。

输出事实与 artifact 规则见[工具输出与引用](agent-tool-output-references.md)，权限见[执行安全入口](../execution-safety/README.md)。

## 后续共用 helper 的约束

若提取共用 runner，必须保留各工具现有的权限、退出码、后台任务和输出治理语义。建议返回 stdout、stderr、exitCode、signal、duration、timedOut、truncated 与启动失败；不能用一个通用 timeout 接口抹掉 Bash 的后台生命周期。

这是一项待评审的内部整理方向，不是已有 `run-process.ts` 实现。当前验收仍直接覆盖各 package 的 Node 端口：退出码、参数边界、超限、abort、后台清理与权限复验。

取消检查必须位于异步路径解析、沙箱准备之后且 spawn 之前，防止准备期间已取消的调用仍创建进程。Bash 前台命令运行中取消，等待进程结束后报告 `TOOL_ABORTED`。取消与转后台同时发生时，已收到取消信号的命令不再登记为新任务。正常非零退出仍报告 `BASH_EXIT_NONZERO`。`blockMs` 到期表示转后台，返回 taskId；不应把它解释为命令执行失败。
