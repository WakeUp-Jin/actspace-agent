# @actspace/engine-driver

外部引擎驱动：把本机的 Claude Code、Codex 包成统一的进程和事件接口。只负责 CLI 协议，不接触 ActSpace 日志、名册或审批通道。

## 接口

公开入口导出 `createEngineDetector`、`detectEngine`、`inspectEnginePath`、`checkEngineCommand`、`watchEnginePath`、`engineCommandEnv`（兼容旧名 `codexCommandEnv`）、`listModels`、`startEngine`、`claudeRecordPath`、`EngineStartError` 及相应类型。

- 桌面端的本地 Host 通过 `ACTSPACE_DESKTOP_DATA_DIR` 读取 `engine-paths/<engine>.json`。指定路径优先于自动查找，配置损坏或指定文件失效时报告不可用。显式传入 `env` 的调用仍只查给定环境。
- `inspectEnginePath` 供桌面设置页读取路径与状态。`checkEngineCommand` 直接对绝对路径运行 `--version` 并检查引擎名称，Windows 只接受可直接运行的 .exe 文件。保留用户选中的启动入口，包括符号链接。选择或恢复时按引擎更新配置版本，检测缓存随之失效。`watchEnginePath` 供已启用的子智能体插件刷新工具注册。
- 自动查找时，`detectEngine` 默认在 macOS 和 Linux 读取登录 shell 的 PATH，并补上当前进程的 PATH。Windows 默认使用进程的 PATH。注入 `env` 时直接按所给 PATH 查找。候选依次执行 `--version`，每个最多 5 秒，跳过坏安装。`detectEngine` 每次都重新查；要缓存用 `createEngineDetector()`，每个检测器自己持有缓存（60 秒，最多 32 个环境，缓存不放在模块里，插件副本才不会各查各的）；全部候选失败时返回第一个错误的第一行。
- Windows 上查找和缓存按大小写不敏感的 `PATH`、`PATHEXT` 工作。版本、登录状态探测和交互进程都隐藏控制台窗口。跳过需要命令解释器的 `.cmd` 和 `.bat`，遇到启动失败继续尝试后续目录。请将可直接运行的 `codex.exe` 或 `claude.exe` 所在目录加入 PATH。
- macOS 和 Linux 默认在 PATH 中找不到可用的 Claude Code 时，再试 `~/.local/bin/claude`。此后 Claude Code 和 Codex 都能回退到 `NVM_DIR` 或 `~/.nvm` 下已安装的 Node 版本，优先匹配数字形式的默认版本，同组从新到旧尝试。显式注入 `env` 时只查给定的 PATH。回退到 NVM 时保留 bin 入口，`engineCommandEnv` 仅为对应的子进程优先选用同目录的 Node，覆盖版本检测、登录检查、模型列表和启动。
- `listModels` 临时启动 CLI 问一次就关：Claude 读 stream-json `initialize` 回包里的 `models`（跳过 `default`，名字取说明里「·」前那段），Codex 读 app-server 的 `model/list`；10 秒内失败返回空列表。
- `startEngine` 在 15 秒内完成初始化；`command` 可指定假 CLI，`env` 合并在进程环境上。启动参数始终关闭用户钩子，不修改用户设置文件。
- `send` 开始一轮，消费 `events` 到 `turn-end` 后可以再次调用。`steer` 要求有进行中的对话；`interrupt` 保留进程。`close` 先中断并关闭标准输入，2 秒未退出即强制结束，可重复调用。Claude Code 把运行中收到的 `steer` 排队：工具边界之后才到的，会在 `result` 之后另起一段（先发 `system init`）才回答；所以发过 `steer` 后收到 `result` 要再等 400 ms 看有没有 `init`，有就接着这一轮，没有才发 `turn-end`。
- 审批事件交给调用方；`respond` 仅同意一次或拒绝。Codex 自动放行前缀只匹配完整命令词，拆开 shell 包装后检查；复合命令、换行命令和命令替换继续交给审批。
- 驱动保留完整工具输出；截断由运行器负责。流式增量和完整文字使用同一个 `messageKey`。事件队列只保留未消费事件，处理量与新到达的帧/块成正比，不扫描历史会话。

## 假 CLI：供驱动与运行器测试共用

路径为 `src/test/fixtures/fake-claude.mjs`、`src/test/fixtures/fake-codex.mjs`。两个脚本都有 Node shebang 和执行权限，可直接放进 `EngineStartOptions.command`。也可建名为 `claude` / `codex` 的符号链接并注入 PATH，测试发现命令和模型列表。两者的 `--version` 都立即成功。

环境变量：

| 变量 | 用途 |
| --- | --- |
| `EE_FIXTURE_SCENARIO` | 选下表剧本，默认 `basic` |
| `EE_FIXTURE_TRACE` | 可选绝对路径，逐行追加启动参数、PID 和收到的原始 JSON 帧，用来验证插入、审批和中断 |

| 剧本 | 行为 |
| --- | --- |
| `basic` | 文字 Before → 工具调用/结果 → 文字 OK → completed；同进程支持多轮，带真实形状的用量 |
| `late-steer` | Claude 专用：工具结果之后留 150 ms 再发 result；这段时间收到的输入排队，result 后发 `system init` 再回 QUEUED 加插入文字、再发一次 result |
| `hold` | 发 Before 后等待；`steer` 回 STEER 加插入文字并结束；`interrupt` 返回 interrupted，仍能开始下一轮 |
| `stubborn` | 发 Before 后忽略 interrupt 和 stdin EOF，验证 2 秒强制关闭 |
| `approval` | 发一个命令审批，等 allow/deny 后写结果并结束 |
| `file-approval` | 同上，改为文件修改审批 |
| `long-output` | 工具完整输出 4000 个 X，供运行器验证 2000 字截断和详情 |
| `startup-error` | 标准错误输出两行后退出，首行为 fixture startup failed |
| `silent` | 初始化不答复，供启动超时测试 |
| `crash` | 收到第一轮输入后异常退出 |
| `api-error` | 返回带两行错误的失败结局 |
| `thinking` | Claude 独有：独立的 thinking 块后发文字，检查块编号和 thinking 的归属 |
| `auto-prefix` | Codex 独有：请求批准 `/bin/zsh -lc 'actspace space board'`，供前缀放行测试 |
| `question` | Codex 独有：发提问请求，等自动拒绝后结束 |
| `model-error` / `model-timeout` | 模型请求报错 / 不答复（Claude 是 `initialize`，Codex 是 `model/list`）；其他剧本 Codex 返回一个带 low/high 强度的模型，Claude 的 `initialize` 回包带 `default`、带说明的、只有显示名的、不支持强度的四种模型 |

`fake-thread` / `/fake/rollout.jsonl` 是 Codex 的会话编号和记录路径。Claude 用启动时传入的 session id 和工作目录计算路径。假 CLI 不创建引擎自己的记录文件，运行器的日志由调用方创建。

驱动单测只在测试模块中把 10 秒模型超时和 15 秒启动超时缩短，不改变生产超时和 2 秒停止期限。

## 验证

```sh
pnpm --filter @actspace/engine-driver test
pnpm --filter @actspace/engine-driver typecheck
ACTSPACE_ENGINE_LIVE=1 pnpm --filter @actspace/engine-driver test -- live
```

真机用例默认跳过，显式启用后两种引擎各跑一次 OK 和一次插入；检查文字、用量、结局、增量编号和记录文件存在。使用独立临时工作目录，不执行工具任务。启动参数分别为 Claude 的 `--settings '{"disableAllHooks":true}'` 和 Codex 的 `-c features.hooks=false`。本机没有 CLI 或没有登录时真机用例失败，不静默跳过。

## Host 协议

工作区插件登记 `engines.detect` 和 `engines.models`。探测先检查命令行是否可执行，再复用名册的 `engineRunnable` 登录检查。两个驱动都支持审批，均未向 Space 暴露原生成员工具。
