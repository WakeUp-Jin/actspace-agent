# ActSpace v2 Runtime 与 Composition

> 当前启动与生命周期说明。整体职责见[总体架构](agent-target-overall-architecture.md)，演进取舍见 [Profile-first 决策](agent-harness-host-refactor-decisions.md)。

## 1. 生产 Profile 与应用所有权

生产 Profile 为 `actspace.headless` 和 `actspace.host`。CLI 的 `run` 用前者完成一次请求。桌面和服务器共用后者。每个 Host 进程持有自己的 root。

- `packages/host/headless` 提供 `headless.runner`；CLI 调用 `run()` 并负责输出与退出。
- 桌面主进程通过 `apps/desktop/src/main/service.ts` 拉起服务。会话、任务和辅助文本操作经协议转发。
- `packages/host/agent-host` 提供远端 `host.application`；bootstrap 通过 CLI 注入的 Runtime 端口启动，负责网关、订阅、维护与资源回收。
- Runtime Boot 返回启动结果与生命周期操作，不重新聚合出另一套通用业务 facade。
- Host 适配器通过包的公开 exports 和本进程 Context 接入应用 Service。Context、Fiber 与 Service 实例不序列化到 IPC、renderer 或 Journal。

## 2. 唯一生产启动入口

`@actspace/runtime` 的 `bootProfileRuntime()` 返回 `BootedRuntimeProfile`：Context/root、manifest、state/diagnostics、restart 请求与 shutdown。内部调用 `bootDshCordis()`；无 `bootProfile`、`BootedProfile` 或 `bootRuntime` 转发别名，不提供 Session/run 业务 façade。

源码：`packages/core/runtime/src/startup/boot.ts`、`packages/composition/boot/src/dsh-boot.ts`。

## 3. Composition 与 Loader

`createProfileComposition()` 选择 kernel/base 与应用 Bundle，应用 Profile/Home/Invocation Patch 和 Host ceiling，产出不可变 `ResolvedComposition`。组合描述不持有运行实例或 Fiber。

受控 `cordis.yml` 是行为装载的文件载体（由 `PLUGIN_CATALOG` 经 `pnpm generate:plugin-loader` 生成），不是第二份可独立改变语义的配置事实源。`assertLoaderTransport()` 对包含 transport name 的组合条目校验文件中的 id/name/inject；不把这项校验夸大成任意 YAML 的完整语义验证。

Static Manifest 保留 identity、codec、依赖与准入信息；Behavior 由 Cordis Include/Loader 执行 `apply(ctx, config)`，领域对象在 plugin tree 中创建。恢复需要的 codec 先于行为激活发现，不以启动旧行为作为解码历史事件的前提。

Profile/Patch schema、digest 和 transport parity 已有实现。Host Profile 保持稳定；Harness 的完整候选装配和选择由 harness-control/boot 负责，详见 [组合分层](agent-spec-profile-bundle-patch-layering.md)。

## 4. 生产 Boot 顺序

1. 取得进程内启动占用，要求显式 `composition` 和 Cordis `configPath`，拒绝缺省回到旧启动路径。
2. 读取组合 manifests 并发现 codec，建立 diagnostics、Host ports、Session/Agent/Prompt 等宿主事实。
3. 创建 root；校验 Loader transport；在挂载配置前注入 `actspace.host`。
4. Include/Loader 挂载配置，等待 settlement，验证 required Services 可见。
5. 检查启动 candidate、Entry/Fiber 和 manifest，记录 diagnostics，保留真实领域 Service。
6. 状态进入 ready，返回 `BootedRuntimeProfile`。Host 再取得对应应用 Service。

启动失败进入清理路径，释放已创建 root 和外部 disposer，并恢复进程启动占用；不发布半初始化的 Profile。具体错误与清理结果由源码和测试决定，文档不承诺所有外部资源均能无条件关闭。

## 5. Shutdown 与 restart

Runtime Profile 生命周期为 `booting → ready → quiescing → disposed`。`requestRestart()` 报告重启需求。Host 基底或 codec 更新须受控关闭后重新 Boot。Harness 可在同一代内更新合规条目，在途调用保留捕获的注册，见[分层规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。

`shutdown()` 先进入 quiescing，再显式等待 `agentRuntime.dispose()` 排空执行、`session.runtime.closeAll()` 关闭会话，最后释放 candidate/root 与 Host 扩展 disposer。Cordis 同树 Effect 的释放顺序不能代替这一 durability 顺序；每阶段失败仍继续尝试后续清理并聚合错误。

Runtime 默认先等待 30 秒，超时后再次请求停止接纳并追加 5 秒最终等待。[独立 Host 启动入口](../../../apps/cli/src/runtime-v2/host.ts)显式改为 10 秒和 4 秒。失败或超时记录 `SHUTDOWN_INCOMPLETE` 并抛出 `RuntimeShutdownFailure`；只有完成清理才进入 disposed 并释放启动占用。并发 shutdown 共享同一请求；实际失败后允许重试，超时后的重试继续等待尚未结束的 cleanup，不重复释放在途资源。Host 必须处理失败结果，不能把退出进程当作持久化成功证明。

CLI 在单次命令 finally 中等待 Profile shutdown；Desktop 退出还需协调 Terminal、Host 扩展与 Electron 资源。真实 reload/quit/flush、Provider 和发行制品验收继续保留在各任务摘要。

独立 Host 的 `HostLifecycle` 管理 ready/draining/blocked，正常停止等待任务、子 Run 和后台 shell，强停设置截止。bootstrap 停止上传维护并等待在途清理，随后 shutdown Runtime，注销订阅并关闭网关/admin。启动失败逆序回收已取得资源，保留原始错误与清理错误。源码位于 `packages/host/agent-host/src/{bootstrap,lifecycle}.ts`，Runtime 不通过反向依赖泄漏进该包。

## 6. 固定边界与验证

- renderer 只通过稳定 DTO 与 IPC 消费应用事实，不运行插件前端代码。
- Host ceiling 是受信任同进程插件的准入与能力契约，不是 OS 沙箱。
- Session Journal 是持久事实源，JSONL 是当前生产存储实现；Projection、live progress、diagnostics 分开。
- Browser Bridge 是顶层 Host capability，不进入通用 TypeScript 插件目录。
- 不把部分实现的 P1/P2、Session Projection 目标写成已通过完整验收。

验证分层见 [Agent 测试策略](agent-testing.md)。当前源码中已删除的 RuntimeHandle/RuntimeFacade 仅在历史决策中保留解释，不构成待恢复的公共 API。


## 清理后的源码位置

`packages/core/runtime/src/startup/` 拥有启动、诊断与退出；`session/` 拥有会话控制和服务装配；`harness/` 拥有默认组合、Run 配置绑定和工厂接线。`profiles/` 保留声明式组合，`projection/` 保留 Host 投影转换。公开入口统一从根 index 和 package exports 消费，不保留 runtime/ 中间转发目录。

ManagedRuns 仅绑定配置、调度器与租约，不再构造 session-long Loop/Inbox 外观或另存 SessionHandle。应用操作直接调用 AgentService 的 submit/designate/cancel；同步活动状态读取的是调度快照，不是第二个任务所有者。

桌面通过服务请求会话标题和辅助文本。原来在主进程内提供这些能力的 `DesktopAppService` 已退役。
