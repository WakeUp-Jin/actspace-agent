# 种子 Agent 与「手」

种子（命令行安装的独立服务）和「手」（把工具借给别的 Agent）的角色划分和关键取舍。源码注释按章节号引用本文，编号不重排。安装命令见[Host 指南](agent-host-guide.md)，借用契约见[服务边界 V3](../架构优化/服务边界-V3-01-手.md)。

## 1. 目标

一次安装支持两种需求。只想让本机 Agent 在另一台机器上执行工具时，可以先不配模型。希望对方自己运行 Agent 时，在该服务上设置可用的默认模型。两种情况下都要先配对。

## 2. 版本与范围

这里说的 V2 是[手机 Web 客户端](../frontend/front-web-pwa客户端规范.md)。独立服务重构另有一套版本号：[服务边界 V2](../架构优化/服务边界-V2-03-地址和调用.md) 说明服务间调用，[服务边界 V3](../架构优化/服务边界-V3-01-手.md) 说明固定工具。中继和传输加密没有实现。

## 3. 概念

| 概念 | 谁做决定 | 执行和记录在哪里 |
| --- | --- | --- |
| 借用「手」 | 调用方的 Agent 选择工具，出借方按本机策略判断能否执行 | 远端按自己的工作区、身份和生效权限执行。调用方收到结果，出借方维护工具调用与授权记录 |
| 远程 Agent 会话 | 远端 Agent 运行模型和工具循环 | 会话和执行记录归远端，桌面作为客户端读取 |
| Space 成员调用 | 协调者派发任务，执行方的实例决定如何完成 | 成员绑定到执行方的实例和会话，调用方保存调用、结果和用量小结 |

## 4. 整体结构

桌面连接本机服务。服务的[连接插件](../../../packages/connections/connections/README.md)管理配对、能力和工具目录。运行模型的一端只需要知道当前会话可以借哪些服务。工具的实际资源、路径和权限判断由出借方负责。

## 5. 种子的插件清单

种子是命令行安装的默认组合。核对某个插件时，按以下顺序查。

1. 在[插件目录](../../../packages/core/runtime/src/plugin-catalog.ts)查所属 Host 或 Harness 和默认开关。`SEED_DISABLED_HOST_ENTRIES` 与 `SEED_DISABLED_HARNESS_ENTRIES` 分别维护两层的种子例外。
2. [CLI Host](../../../apps/cli/src/runtime-v2/host.ts)调用 `seedDisabledPlugins`，合并默认关闭项、种子禁用项以及配置中的 `plugins.disable`，再从禁用集中去除 `plugins.enable` 指定项。这是 Harness 初始集，Host 另算禁用项。可关闭项优先取 `settings.tools.plugins` 中的显式设置，其次才看启动配置和默认值。Harness 禁用保留历史事件所需的 codec。
3. 查看启动时实际可用的端口和工具，再按第 7.1 节判断能否借用。已安装、已装载、可外借是三个独立问题。

## 6. 两种模式怎么定

[配置解析](../../../packages/host/agent-host/src/config.ts)不从 `host.json` 读取模型。[Host 描述](../../../packages/host/agent-host/src/plugins/host.ts)在运行配置缺少 `defaultModel` 时报告 `role: "hand"`，有默认模型时报告 `role: "agent"`。服务器可以保存多条连接。配置和清除默认模型见[服务器的模型](agent-seed-deploy-and-remote-model.md)第 5 节。

普通会话的借用偏好未设置时，[连接目录](../../../packages/connections/connections/src/hand-directory.ts)对手默认开启，对完整 Agent 默认关闭。一个有模型的服务仍可出借工具。Space 另按成员绑定和开关判断。

## 7. 手的调用

### 7.1 手有哪些工具

[插件目录](../../../packages/core/runtime/src/plugin-catalog.ts)中 `handExcluded` 为 `true` 时排除该项声明的全部工具，为名称数组时只排除指定工具。调用端还会[过滤可借工具](../../../packages/hand/tool-remote-hand/src/execute.ts)，要求支持 Agent 模式并排除 `remote_hand` 自身。最终可用范围受这条连接和当前会话限制。

### 7.2 为什么只注册一个工具

为每台服务器的每个工具注册代理时，工具名和定义会随连接状态变化，还要解决服务重名，所以只注册固定的 `remote_hand`。模型按需查目录，审批和结果仍要让用户知道实际执行的服务和工具。参数、分页和短标识见[服务边界 V3](../架构优化/服务边界-V3-01-手.md)第 3 节。

### 7.3 谁批准，谁执行

服务间借用先检查配对上的借用开关和权限上限，再由出借方评估操作，调用方按会话规则发起审批。出借方在执行前再核对判断编号、动作摘要和答复。借用方权限不能代替出借方检查。普通会话、Space 协调者、成员和子智能体的可用范围，以及断线取回、输出归属与失效规则，见[服务边界 V3](../架构优化/服务边界-V3-01-手.md)第 3 至 5 节。断线取消与原调用的核对见[连接和凭证](../架构优化/服务边界-V2-02-连接和凭证.md)。

## 8. 协议入口

[共享协议](../../../packages/util/shared/src/host-protocol/hand.ts)定义服务描述、工具目录、判断和结果。接口注册与能力检查见[方法表](../../../packages/util/shared/src/host-protocol/index.ts)。需要区分模型调用的 `remote_hand` 与服务间的 `hand.*` 方法。断线后用原调用编号查询结果，结果未知时不得自动重做。

## 9. 连接与配对

[部署和连接码](agent-seed-deploy-and-remote-model.md#3-部署命令打印的内容)说明直连和 SSH 两种输入。凭据保存在服务端。连接方向、凭据撤销、调用权限和借用权限分别见[连接和凭证](../架构优化/服务边界-V2-02-连接和凭证.md)。

## 10. 完整 Agent 的远程面板

[面板协议](../../../packages/util/shared/src/host-protocol/panels.ts)规定 `sessions.panel` 可读子智能体、后台任务和上下文。子会话按自身 ID 观察，停止后台任务用 `tasks.stopBackground`。面板可用性以目标服务公开的能力为准。

## 11. 安装与分发

开发部署用[部署脚本](../../../scripts/dev-deploy.mjs)，安装和服务单元由[安装脚本](../../../scripts/agent-cli/install.sh)生成。配置路径、工作区、升级和卸载见[Host 指南](agent-host-guide.md)。npm 包尚未发布，见[待办](../../todo.md)。

## 12. 桌面端界面

[设置页](../frontend/front-设置页规范.md#9-agent-服务器)把手和完整 Agent 放在同一个列表，按角色显示借用开关和配置按钮。借工具时仍在本机会话中工作，不需要为每次调用新建远程会话。服务器 Agent 作为 Space 成员的规则见[成员与审批](../架构优化/服务边界-V2-04-Space成员和审批.md)。

设计上的取舍是让用户在批准前看到执行位置，并让失败记录保留来源，避免把另一台机器的路径当成本机路径。显示时机见[中间消息区规范](../frontend/front-中间消息区规范.md)，审批字段和统计来源见[手的调用与审批](../架构优化/服务边界-V3-01-手.md)。

## 15. 保留的决定

默认使用独立工作区，避免用户把整个家目录交给远端命令。服务器侧的写入和沙箱恢复有平台限制，见[沙箱实现说明](../execution-safety/agent-沙箱设计.md)。
