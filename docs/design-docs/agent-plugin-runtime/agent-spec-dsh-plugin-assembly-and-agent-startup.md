# 插件组装与任务执行链

本文只追踪生产入口；领域契约由各专题维护。

## 启动、选择和执行是三个时间点

1. CLI 单次 `run` 使用 `actspace.headless`，独立服务使用 `actspace.host`，两者都由 `bootProfileRuntime()` 启动。桌面端管理本机独立服务，客户端通过协议访问它。
2. Boot 发现 codec、注入 Host ports，经 `bootDshCordis()` 挂载受控 `cordis.yml`，等待 required services 就绪。
3. `AgentRuntimeService` 组装 Host 调度器与 Harness Control。启动器选择 `main` 组合。启动候选失败的回退与已选 Harness 恢复失败的阻断见[组合规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。
4. 客户端提交内容，`AgentApplication.submitTask()` → `ManagedRuns.service` → `AgentService` → `TaskLedger`。接收回执与执行结束分离。
5. `SessionRunManager` 依任务记录和当前执行约束准备调用，取得所选 Harness 的租约，通过 `agent.run-factory` 创建 Run。已有 Run 沿用执行实例和代次，工具可在后续步骤看到原地替换。
6. Run 收尾先等待实例停止与清理，再写入终态并释放租约；Headless 等待 settlement 后返回通用 outcome/value。Desktop 通过 task snapshot、durable projection 和 live stream 展示结果。

## Host 和 Harness

Host 持有 Session、存储、调度、审批和连接生命周期。Harness 持有可替换的 Loop、工具、Prompt、上下文和模型执行策略。Host + Harness 组合成可运行应用；同一 Session 不等于同一个长寿命 Loop。

[插件清单](../../../packages/core/runtime/src/plugin-catalog.ts)统一登记内置条目。`loaders` 决定每个条目的装配位置。

- Host 侧据此生成 `TRUSTED_LOADER_ENTRIES` 和 [cordis.yml](../../../packages/core/runtime/cordis.yml)。修改后先 `pnpm build:deps`，再运行 `pnpm generate:plugin-loader` 和 `pnpm check:packages`。
- 默认 Harness 据此生成 `DEFAULT_HARNESS_ENTRIES`。`build-default-harness.mjs` 根据 `module` 构建共享内核与各工具插件产物。`isHarnessToolPlugin` 同时识别静态工具和动态工具。`files.json` 记录产物和导入信息，`prepareDefaultHarnessArtifact` 按清单发布，单个工具插件可以独立替换。产物分两层：内核条目（Loop、上下文、工具运行时、沙箱、审批）共用一个代码分割闭包，发布为 `actspace.default-harness`；每个贡献工具的插件单独打成自包含的 `plugins/<entry>/plugin.js`，以自己的 pluginId 发布。工具插件只经服务与内核交互，所以分开打包不会复制依赖模块身份的代码（`instanceof`、Symbol、WeakMap）。发布前校验产物和共享模块摘要。
- Host 设置、外部端口和能力上限还会影响实际挂载结果。判定规则见[组合规范](agent-spec-profile-bundle-patch-layering.md)第 4、7 节。排查开关与实例见[插件结构](../架构优化/02-插件结构设计.md)第 5、7 节。

HarnessControl 的生产生命周期仍由 `agent-runtime` 行为持有。独立 `harness-control/plugin` 为可选装配入口，不与当前生产路径同时挂载；它不是另一个选择状态所有者。

## 用户任务与通知

用户输入统一进入 TaskLedger。插入当前 Run 是 pending Task 的 designation，撤回后仍是同一排队内容。提交时记录任务配置，恢复与继续执行沿用相应记录，并受当前权限限制。闲置时可以切换 Chat、Plan、Agent 模式，执行中不更换 Loop。具体见[Task 与 Run 生命周期](agent-task-run-lifecycle.md)和[形态与模式](../agent-runtime/agent-forms-and-modes.md)。

`/compact` 是同队列的调度操作：空闲执行、忙碌排队、pending 可取消，不作为普通模型提示。其终态及 compacted/error 结果持久化在 Task 事件中；不必为了操作构造 Run。

后台工具通知仍可使用领域 Inbox，不能因用户队列迁移删除其 codec 或通知职责。

Cordis emit 仅通知事实变化；订阅端重新读取快照。通知失败不能撤回 durable commit。干预事件的 waterfall/serial 等模式按公开 `@mode` 契约使用，不再造第二套事件总线。

## 资源与证据

Session 通过 `session.store` 使用 `session.storage`，生产 JSONL Provider 和测试内存 Provider 实现同一契约。关闭必须等待资源静止，失败继续尝试其他资源并报告；超时只结束等待，不意味着资源已经释放。

实现入口：`runtime/src/startup/boot.ts`、`runtime/src/harness/managed-runs.ts`、`agent-service/src/{application,service,run-manager,task-ledger}.ts`。

继续阅读：[Runtime 生命周期](agent-target-runtime-architecture.md)、[存储边界](agent-spec-session-core-persistence-separation.md)、[重构决定](agent-harness-host-refactor-decisions.md)、[测试策略](agent-testing.md)。
