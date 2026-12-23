# 执行安全入口

## 文档

- [工具权限模型](agent-tool-permission-model.md)：三种权限模式、决策合并、一次性批准、会话授权、审批协议和各 Host 的行为。
- [沙箱设计](agent-沙箱设计.md)：沙箱管理器和各平台后端。Windows 已实测和没实测的范围见该文第 5.3 节和[技术债「Windows 原生隔离」](../../exec-plans/tech-debt-tracker.md#windows-原生隔离)。
- [权限设计规则和原则](agent-权限设计规则和原则.md)：新增权限能力前要对照的原则。
- [工具运行时 ABI](../agent-plugin-runtime/agent-spec-tool-runtime-abi.md)：definition、permission、approval、prepared execution、checkpoint、result 与恢复的契约。恢复时怎么判断一次调用有没有开始，见[事件模型](../agent-plugin-runtime/agent-spec-dsh-event-model.md)的工具分发标记。

## 代码

- `packages/core/tool-runtime/`：Tool Registry、PermissionEngine、prepared execution、Lease、脱敏与按序提交。
- `packages/fs/tool-fs-read/`、`packages/fs/tool-fs-search/`、`packages/fs/tool-fs-write/`、`packages/shell/tool-shell/`、`packages/web/tool-web/`、`packages/image/tool-image-generation/`、`packages/image/tool-image-inspection/`：各工具自己的权限合同。
- `packages/approval/approval/`：和 Host 无关的 ApprovalBroker 契约。`packages/approval/auto-review/`：自动审批。
- `apps/desktop/src/main/remote-hosts/approvals.ts`：桌面审批适配。
- [一次性 CLI 审批](../../../apps/cli/src/runtime-v2/approval.ts)用于 `run`。服务进程用独立的 Host 审批通道，见权限模型第 17 节。

## Bash 的边界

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

## 没有做的

权限模型第 2 节列的那些，加上运行中热更新 policy。重新立项时要写新的设计和 execution plan。
