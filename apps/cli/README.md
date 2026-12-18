# ActSpace 命令行

`pnpm package:agent-cli` 生成带生产依赖的命令行包；运行需要 Node 22.19 以上。

## 检查插件改动

`actspace-agent check --worktree <目录> [--json]` 检查已登记的插件 worktree。数据目录由 `<数据目录>/harness/worktrees/<key>` 推出。配置、清单和文本取自当前提交，源码和类型取自检出目录。未提交的改动会触发标准错误提示和 JSON 的 `dirty: true`，检查照常进行。Windows 下可在 PowerShell 直接调用这条命令，工作目录的路径包含空格时请加双引号。

通过退出 0，检查失败退出 1，用法或环境错误退出 2。检查在临时目录启动，不调用模型，不联网，不获取数据目录写锁。

`host` 和 `run` 把启动器路径 `ACTSPACE_PLUGIN_CHECK` 和当前可执行文件路径 `ACTSPACE_PLUGIN_CHECK_NODE` 传给 Bash。插件仓库的 `./scripts/check.sh` 用启动器运行同一条命令。桌面版用 Electron 以 Node 模式运行 `service/dist/cli.js`。

## 评估容器的外来产物

`run --harness <选择文件> --foreign-artifacts <产物目录> --sandbox-inherited` 仅供 Harbor 评估容器使用。
它校验源产物文件，将源 Host 固定的共享模块引用还原为已登记的模块名，再用容器 Host 的共享模块重新发布。
重新定位后的选择仍走正常的 `validateCandidate`；目标 Host 缺模块或不兼容时启动失败。
共享模块的路径和完整性仍绑定当前 Host，源目录保持只读。每次评估须使用没有选择历史的独立数据目录。

## 一次性沙箱的审批

CLI 没有交互审批界面。默认遇到 `ask`（包括 full-access 下的 `delete_file`）立即拒绝，运行结果为 `APPROVAL_REQUIRED`，退出码 4。
一次性评估容器可使用 `--sandbox-inherited --approve-all`，让每次 `ask` 自动批准。
没有 `--sandbox-inherited` 时使用 `--approve-all` 会报错退出；它只供已由外层沙箱隔离的评估使用，不改变工具的权限契约。

## 本机服务与模型

`host init` 默认创建回环监听配置。`host serve` 手动启动，`host stop` 等在运行的任务完成。systemd 安装时初始化和启动都传 `--systemd`。桌面应用通过 IPC 启动 `host serve --desktop --replace`，只在管道内交付临时令牌，子进程就绪后返回回环地址和本次持有者。

`model add --provider <编号> --type <协议> --base-url <地址> --model <名称> --key-stdin` 从标准输入接收密钥。Anthropic 可选 `--auth-scheme bearer` 或 `x-api-key`。服务在线时由服务合并改动，离线时命令先取得同一把目录锁。模型改动从下一次运行生效。

`run --model` 接受接口模型名或 `提供商/接口模型名`。优先使用数据目录中已配置的模型。评估容器可用 `LLM_PROVIDER`（默认 `deepseek`）、`LLM_API`、`<PROVIDER>_BASE_URL` 和 `<PROVIDER>_API_KEY` 临时指定连接。变量名前缀使用提供商编号的大写形式，例如 `ACTSPACE_EVAL`。协议可选 `openai-completions`、`openai-responses` 或 `anthropic-messages`。可用 `LLM_AUTH_SCHEME` 指定 Anthropic 鉴权方式，用 `LLM_PROXY_URL` 指定该连接的代理。临时连接只在本次运行的内存里生效，不覆盖同名连接，也不向该连接添加模型。

`pair` 先只读查询运行中服务的监听地址和实际端口。选址成功后，服务再次核对入口才签码。`host pair` 可单独签码。手动启动固定使用本机回环，可用 `--ssh-alias` 生成隧道连接码。桌面模式须先启用对外监听，配对不会使用桌面专用端口。

`run` 默认使用临时目录。`--persist` 和 `--resume` 在打开会话前检查目录锁，服务占用时返回「服务正在运行」。
