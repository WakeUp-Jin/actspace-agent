# ActSpace 命令行

`pnpm package:agent-cli` 生成带生产依赖的命令行包；运行需要 Node 22.19 以上。

## 评估容器的外来产物

`run --harness <选择文件> --foreign-artifacts <产物目录> --sandbox-inherited` 仅供 Harbor 评估容器使用。
它校验源产物文件，将源 Host 固定的共享模块引用还原为已登记的模块名，再用容器 Host 的共享模块重新发布。
重新定位后的选择仍走正常的 `validateCandidate`；目标 Host 缺模块或不兼容时启动失败。
共享模块的路径和完整性仍绑定当前 Host，源目录保持只读。每次评估须使用没有选择历史的独立数据目录。

## 一次性沙箱的审批

CLI 没有交互审批界面。默认遇到 `ask`（包括 full-access 下的 `delete_file`）立即拒绝，运行结果为 `APPROVAL_REQUIRED`，退出码 4。
一次性评估容器可使用 `--sandbox-inherited --approve-all`，让每次 `ask` 自动批准。
没有 `--sandbox-inherited` 时使用 `--approve-all` 会报错退出；它只供已由外层沙箱隔离的评估使用，不改变工具的权限契约。

模型环境变量沿用 `LLM_PROVIDER`、`LLM_API`、`LLM_MODEL`、`<供应商>_BASE_URL`、`<供应商>_API_KEY`、`LLM_PROXY_URL`。
Anthropic 自定义连接可用 `LLM_AUTH_SCHEME=bearer`；默认或 `x-api-key` 使用 API Key 请求头。Bearer 模式只发送 `Authorization`。
