# Windows 兼容性与候选版验收

## 执行状态

**Windows 10 本机程序验证通过，桌面点击和远端验收待执行。** [总计划](../../exec-plans/active/20261214-windows-v020/README.md)和[执行过程](execution-process.md)覆盖本次夜间工作。只在 `codex/windows-compatibility-fix` 开发，基线为 `9a741a76`。本地没有可用于推送的 GitHub 认证，尚无远端 PR 和三端 CI 结果。

## 核心变更清单

| 变更 | 结果 |
| --- | --- |
| Windows 启动与持久化 | 修复开发命令、Host 目录访问、Cordis 目录识别、会话写入与恢复、进程清理及浏览器助手安装 |
| 独立插件 | `@actspace/tool-pwsh`、`@actspace/sandbox-windows` 和 `@actspace/sandbox-appcontainer` 通过 Host 接口协作。原 Bash 工具与 Unix 后端保留 |
| 两层验证 | 包级回归测试覆盖三端分支。原生测试复用同一入口检查开发构建和解压制品 |
| CI 与发布 | 三端成功才可通过代码变更的 CI 汇总。四档制品逐个解压验证，准备双语候选版草稿和校验文件 |

## Agent 已完成的验证

- Windows 10 x64、Node 22、pnpm 10.33.0。构建、应用类型检查、lint、契约矩阵及包检查通过。包检查实际读取 104 份工作区清单、79 行插件目录并校验 87 页文档。
- PowerShell 25 项、Windows 沙箱 13 项、Host 213 项、会话 JSONL 63 项、Space 147 项、浏览器助手重试 7 项、桌面远程命令和审批恢复 44 项通过。另跑了 Shell、通用沙箱、客户端、存储、任务与其他受影响包的回归用例。仅统计选定套件，不代表全仓在 Windows 全量通过。
- 四份脚本测试共通过 20 项，跳过 4 项仅限 Unix 的进程用例。首次源码原生测试通过 6 项，解压包通过 7 项。补测解释器探测和审批后，解压包在 Windows 10 默认环境下 7 项通过、1 项因未安装 PowerShell 7 跳过。额外提供便携版 7 后，本机以 CI 模式验证 8 项全部通过。移除 7 后确认 CI 模式会失败。真实 Electron 中验证 Host 就绪、输入框可用、会话列表可读和退出清理。对话使用模拟模型。Computer Use 无法连接本机桌面通道，因此这些结果只代表程序内原生验收，未验证人工点击流程。
- 本地 ZIP 另验桌面及 Host 依赖、浏览器助手、代理初始化及 Python 3.12.16。包未签名，缺少两份 Linux 评测 CLI，只用于本地试用。正式工作流仍需完整制品。

### AppContainer 追加验收

- 本机 Windows 10 家庭版 22H2，内部版本 19045，使用普通用户运行命令。Host 获取当前架构和版本，实测 MXC 不可用，PowerShell 选中 `appcontainer`。使用 ActSpace 仓库做只读验证，读取 README 与后端源文件存在性，返回码 0，清理正常。
- 沙箱与命令工具五个包共 329 项通过，19 项跳过。AppContainer 的 37 项全部通过，含 PowerShell 5.1 与便携版 7.7.1 的真实进程、子进程、工作区、Git 占位保护、回环网络、超时、取消和清理。Hand 服务另通过 58 项，插件与默认 Harness 通过 24 项。
- 本轮 Windows 本地测试 ZIP 的 SHA-256 为 `50094314d4eb7f05d91816588bf96cf43a58723688f464b932fb6f931b59fc18`。用系统自带 5.1 验收，8 项通过，跳过仅适用于 7 的一项。加入便携版 7 后 9 项全部通过，含随包 Harness 的真实插件注册和执行。程序内模拟一次性准入，未操作桌面审批按钮。
- 上述结果仅覆盖此测试包。当前没有切换 Windows 版本，没有在 Win11 上运行 MXC，也未验证真实模型和 Computer Use 点击。

## 人工验证指引

### 合并前

1. 将当前分支推送至同名远端，向 `main` 提一个 PR。查看三个系统的「构建与原生验证」及「CI 汇总」。有管理权限的维护者需把「CI 汇总」加入主分支必需检查，保留「仓库基础检查」。
2. 在支持 ProcessContainer 拒绝路径规则的 Windows x64 环境构建。执行以下 PowerShell 命令，确认父子进程验证走到隔离成功，不能只看到能力不足的提示。

```powershell
node scripts/prepare-windows-sandbox.mjs
$env:ACTSPACE_TEST_WINDOWS_SANDBOX = "1"
pnpm.cmd --filter @actspace/sandbox-windows test
```

3. 在已授权的测试环境用 Mac 客户端连接 Windows Host，发出只读命令 `Get-Location`。先拒绝并检查无命令结果，再批准新请求。核对执行端、意图、命令和工作目录，断开后重新连接，检查审批卡与任务终态。交换两端并确认 Bash 仍使用 Unix 解释器。
4. 在普通用户下解压 ZIP，启动 `ActSpace.exe`。新建中文路径工作区，验证实际模型对话、取消、重启与历史恢复。浏览器助手已验证安装及帮助输出，Chrome 扩展注册、连接与实际操作需另验。

### 发布前

按[候选版计划](../../exec-plans/active/20261214-windows-v020/release.md)用空标签演练完整制品，检查四个平台的归档、清单与 SHA-256，再从通过 main CI 的提交准备候选标签。当前未创建标签、Release 或更改分支保护。

## 已知风险和遗留事项

本机不支持 MXC 所需的 PSEC 路径拒绝能力。AppContainer 仅支持离线 PowerShell，工作区大小、链接、依赖目录、写回范围和冲突处理存在限制，见[后端说明](../../../packages/sandbox/sandbox-appcontainer/README.md)。沙箱不可用时沿用现有沙箱外审批策略，已选择沙箱的执行不能静默降级。Windows 后端将禁止写入收紧成禁止读写，可能影响需要读取受保护 Git 配置的操作。见[技术债追踪](../../exec-plans/tech-debt-tracker.md)。
