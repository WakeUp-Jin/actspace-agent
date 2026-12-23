# ActSpace v2 总体架构

验证边界：P4、P5 的自动化与 Computer Use 走查在本机夹具上完成，不代表真实云部署或外部 Provider 已验证。

## Host、Harness 与 Run

Host 承担进程、存储、凭据、连接和生命周期管理。Harness 是其上独立装配、可以替换的插件组合。每个 Run 持有一个 Harness 代次的租约，后续 Step 可以看到该代次内原地生效的变更。代次和修订号的区别见[装配与生效规则](agent-spec-profile-bundle-patch-layering.md)。

主 Run 取得当前已启用组合的租约。子 Run 沿调用方作用域取得同一代的独立租约。已有租约时，该 Harness 不能卸载再挂载。原地更新保留代际，后续 Step 可以看到替换后的条目，运行中的 Loop 本身不切换。审批和生效条件见[自我改进流程](../自进化的方案设计/V4-02-自我改进-修改检查与上线.md)。

```mermaid
flowchart TD
  D[Desktop 客户端] --> LOCAL[本机独立 Host]
  D --> REMOTE[远端 Host]
  WEB[Web / PWA] --> REMOTE
  C[CLI run] --> HEADLESS[Headless Host]
  REMOTE --> APP[AgentApplication / AgentService]
  LOCAL --> APP
  HEADLESS --> APP
  APP --> RUN[ManagedRuns / Harness 代次租约]
  RUN --> H[Harness: Loop / Prompt / LLM / Tools / Subagent]
  H --> S[Host Session 服务 / Journal / Projection]
  S --> CLIENT[客户端 DTO / IPC / WSS]
```

图中共享节点表示实现复用。每个 Host 进程独立装配 Cordis 服务。Patch 定义候选组合，生效时区分启动装配、原地更新和空闲重挂，见[Profile / Bundle / Patch](agent-spec-profile-bundle-patch-layering.md)。

## 职责与源码入口

| 模块 | 职责与边界 | 源码 |
| --- | --- | --- |
| CLI 适配器 | 参数、输出/退出、managed Runtime 加载与 Host ports | `apps/cli/src/runtime-v2/{host,host-adapter,host-command}.ts` |
| 独立 Host | 认证、网关、文件、订阅、维护；drain/强停/诊断 | `packages/host/agent-host/src/{bootstrap,lifecycle}.ts` |
| 桌面客户端 | Electron 窗口、IPC 和要用 Electron 的本机能力。凭据、会话和远端连接都在服务里，主进程不装配 Runtime | `apps/desktop/src/main/`（`ipc/`、`remote-hosts/`） |
| Runtime / Boot | Profile composition、可信 codec 发现、Cordis 装配和 shutdown | `packages/core/runtime/`、`packages/composition/boot/` |
| Harness 控制 | 固定产物、候选验证、授权启用、恢复与选择 | `packages/harness-evolution/harness-control/` |
| 应用和调度 | AgentApplication 应用操作、AgentService 任务调度、ManagedRuns 持有运行实例 | `packages/core/agent-service/`、`packages/core/runtime/src/harness/managed-runs.ts` |
| 客户端策略 | 桌面主进程启动服务并转发请求。Headless 处理单次任务、信号和退出 | `apps/desktop/src/main/service.ts`、`packages/host/headless/` |
| Harness 领域 | Loop、Prompt、Context、LLM、Tools、Compaction、Subagent | 对应独立 package |
| Session | 接纳、持久化、checkpoint、投影 | `packages/session/` 及 Runtime Session controller |
| 固定 renderer | 展示 DTO，提交意图，不执行插件代码 | `apps/desktop/src/renderer/` |
| Browser Bridge | 外部 Go/Chrome Host capability | `browser-bridge/` |

依赖方向为 `Runtime → agent-host`；Host bootstrap 通过注入 `bootRuntime` 获取窄端口，不能反向 import Runtime。Node 端口直接从 `@actspace/agent-host/node-ports` 消费，CLI 不保留空转发层。

## 输入、事件与持久化

队列记录内容与接纳时的配置，取值与恢复规则见[任务生命周期](agent-task-run-lifecycle.md)。运行中不切 Chat/Plan/Agent 模式；同会话下一条独立任务可以改变模式。应用操作、调度与执行有真实职责，不为减少层数而合并。

Cordis 原生事件是唯一插件事件机制：通知 `emit` 不等待观察者，注册处隔离异常；干预用 waterfall/serial；必须完成的动作如 `session.checkpoint.flush()` 用 Service。资源回收对应监听、timer、任务和租约的所有者，不承诺撤销文件或网络已发生的副作用。

Journal 是恢复事实源，Projection、live progress 和 diagnostics 各自分离。`session/event` 的内存接纳通知不等于 fsync；真正持久化由显式 checkpoint 保证。Session Format v1 仍是当前格式，名称中的 v1 不意味着过期。

## 阅读路线与非目标

- [Runtime 与 Composition](agent-target-runtime-architecture.md)：Profile 启动与生命周期。
- [Cordis ABI](agent-spec-cordis-event-abi-and-eventhub-retirement.md)、[Loop 插入面](agent-spec-cordis-event-abi-and-eventhub-retirement.md)：事件与屏障。
- [Host 指南](agent-host-guide.md)：连接、附件与维护。
- [测试策略](agent-testing.md)：包、进程和真实 UI 的证据边界。
- [设计决策](agent-harness-host-refactor-decisions.md)：讨论历史；最新简化结论覆盖共享实例探索。

客户端功能见[Web / PWA](../frontend/front-web-pwa客户端规范.md)，名册、成员和协调 Agent 见[多智能体协作](../多智能体协作/README.md)，插件修改与评估见[自进化设计](../自进化的方案设计/README.md)。

## 独立 Host 装配与退出

CLI `runtime-v2/host.ts` 保留 managed Runtime 加载、Profile 和模型/工具端口组装；`agent-host/src/bootstrap.ts` 拥有认证、网关、订阅、上传维护与启动失败回收；`lifecycle.ts` 协调状态、诊断、drain 和强停。模块通过 `HostRuntime` 端口连接，不引入 agent-host 到 Runtime 的反向依赖。

正常停止等待任务、子 Run 和后台 shell；强停保留截止退出。上传维护停止调度后等待当前 pass 完成，再释放相关资源。重试 stop 不重复释放。用户命令、WSS/SSH、配置与数据路径不变。

启动、配对和停机命令见[Host 使用指南](agent-host-guide.md)。
