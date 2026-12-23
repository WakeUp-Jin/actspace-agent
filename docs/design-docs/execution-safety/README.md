# v2 执行安全入口

> 当前 v2 执行安全事实入口。

## 当前状态

- [`agent-tool-permission-model.md`](./agent-tool-permission-model.md)：权限模型事实源；支持 `default/auto-review/full-access`，once 与 Desktop 文件、限定 Bash Session Grant 已实施。
- [`agent-沙箱设计.md`](./agent-沙箱设计.md)：沙箱设计；工具沙箱已实现（Harness 插件 `sandbox` + nono / Seatbelt 后端）；Windows x64 有 `sandbox-windows`（Microsoft ProcessContainer）和 `sandbox-appcontainer` 两种后端，已实测和没实测的范围见该文第 5.3 节和[技术债「Windows 原生隔离」](../../exec-plans/tech-debt-tracker.md#windows-原生隔离)。
- 权限 Runtime、文件/Bash once、mode、Journal 与 Host 直接切换的自动化实施已完成；Desktop 文件 Session Grant 的恢复、管理与撤销已实现，真实 Electron 的主题/重启矩阵保留人工验收。

## 当前事实源

- [`../agent-plugin-runtime/agent-spec-tool-runtime-abi.md`](../agent-plugin-runtime/agent-spec-tool-runtime-abi.md)：definition、permission、approval、prepared execution、checkpoint、result 与 recovery 契约；
- `packages/core/tool-runtime/`：Tool Registry、PermissionEngine、prepared execution、Lease、redaction 与 ordered commit；
- `packages/fs/tool-fs-read/`、`packages/fs/tool-fs-search/`、`packages/fs/tool-fs-write/`、`packages/shell/tool-shell/`、`packages/web/tool-web/`、`packages/image/tool-image-generation/`、`packages/image/tool-image-inspection/`：文件、Bash、Web、图片等 concrete capability；
- `packages/approval/approval/`：Host-neutral ApprovalBroker 契约；
- `apps/desktop/src/main/remote-hosts/approvals.ts` 负责桌面审批适配。
- [一次性 CLI 审批](../../../apps/cli/src/runtime-v2/approval.ts)用于 `run`。服务进程使用独立的 Host 审批通道，参数和行为见[权限模型](agent-tool-permission-model.md)第 17 节。

## 执行顺序

```text
Tool Definition
→ 参数解析与 schema validation
→ Host capability / activation lease
→ 结构化资源提取与 canonicalization
→ Global Boundary + Tool Permission
→ resolve Session Grant
→ deny | ask | allow
→ auto-review（符合条件的 ask，未获准则转人工通道，无通道拒绝）
→ once/session approval + admission re-check
→ dispatch checkpoint
→ executor body
→ result redaction / artifact ownership
→ ordered commit
→ Journal terminal event
```

### deny

硬拒绝必须在副作用开始前终止，并返回稳定 code / reason。Approval 不能覆盖 manifest Host ceiling、缺失 required capability 或 destructive hard guard。

### ask

审批请求绑定：

- `requestId`；
- `callId`；
- Session / Agent Run；
- plugin / tool identity；
- definition digest；
- normalized args digest；
- requested effects；
- risk 和脱敏参数摘要。

一次批准只对当前准备好的调用有效。可复用范围必须来自 Runtime 的会话授权建议。签发、复用和撤销见[权限模型](agent-tool-permission-model.md)第 11 节。

### dispatch checkpoint

恢复时检查[工具分发标记](../agent-plugin-runtime/agent-spec-dsh-event-model.md)。已记录分发且没有终态的调用按 `outcome-unknown` 处理，不自动重试。未记录分发标记时才按 `not-started` 处理。

## Bash 当前边界

- [命令检查](../../../packages/shell/tool-shell/src/command-rules.ts)在各种权限模式下都生效。脚本、管道和重定向规则见[脚本执行](../tool-system/agent-script-execution.md)，会话授权与出沙箱审批见[权限模型](agent-tool-permission-model.md)第 16 节。
- 运行隔离取决于执行端可用的后端。Linux 常规命令通过 Git 文件快照和恢复保护 hooks 与配置。[沙箱设计](agent-沙箱设计.md)第 5、9 节区分平台、继承模式和失败提示。普通 `EACCES` 不触发沙箱拦截提示。
- [Bash 子进程](../../../packages/shell/tool-shell/src/node-ports.ts)通过 [toolChildEnv](../../../packages/util/shared/src/child-process-env.ts)按名称或值过滤可识别的凭据，再补充会话临时目录和可用的 Python 环境。过滤无法保证任意秘密都能被识别。密钥仍应通过专用端口提供。

## Host 边界

- renderer 不执行工具，不持有 Node capability；
- Plugin manifest 声明 required / optional Host capability；
- Host 只注入已允许的 filesystem、shell、network、artifact、browser 和 credential port；
- concrete plugin 不能自行从全局环境发现额外能力；
- artifact 必须绑定 Session / call owner，并在读取时校验路径、大小和 digest；
- Browser Bridge 属于 Host capability，不因 Browser Tools package 激活而自动视为可用。

## 当前未实现

- 跨 Session、project 或用户级持久 Grant；
- 任意命令 pattern 的 Bash Session Grant（现在只有符合既有前缀规则的 Bash 审批可以选会话范围，见权限模型）；
- 运行中热更新 policy；
- 不可信第三方插件沙箱；
- 对 shell expansion（`$`、命令替换、子 shell）的安全静态分类。

上面这些现在都没有立项。重新立项时必须新增 v2 设计和 execution plan，不能直接恢复旧文档里的 v1 类型或文件路径。
