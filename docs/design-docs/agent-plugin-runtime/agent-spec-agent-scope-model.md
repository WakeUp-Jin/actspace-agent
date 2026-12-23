# ActSpace v2 Agent Scope 模型设计规范

本文定义 Agent Scope 的身份、父子关系、注册可见性、事件准入、资源所有权和 Agent subject 绑定。事件与钩子查[Cordis ABI](agent-spec-cordis-event-abi-and-eventhub-retirement.md)，持久事实查[Session 事件](agent-spec-dsh-event-model.md)，工具调用查[Tool Runtime ABI](agent-spec-tool-runtime-abi.md)。子智能体怎么用 Scope（子会话、工具列表、取消）见[子智能体运行规范](../collaboration/agent-subagent-runtime.md)。实现在 `packages/core/scope/src` 和 `packages/core/agent/src/dispatch.ts`。

## 1. 目标

Scope 原语同时服务四类行为：Agent、Preset 和 Subagent 的能力注册可见性，Agent 事件的精确准入和父子观察关系，Prompt、Tool、listener、timer、subprocess 等资源的生命周期所有权，以及 Agent subject 与事件 dispatch carrier 的身份一致性。

Scope 不是另一个权限系统，也不是把任意 Cordis Service 自动复制到子 Agent。它是同进程受信任插件之间的可见性、路由和清理边界。

本规范区分 Scope 原语与生产 Run 接线：`scope.child()` 建立继承链，`isolatedChild()` 创建独立 Scope。生产子 Run 单独取得父 Run 所在 Harness 同一代的租约，并从该 lease 派生 Scope；它与父 Run 的关系通过 Session lineage、权限输入和取消链表达。

## 2. 核心决策

### 2.1 只有一套 Scope 身份

ActSpace 继续使用 `AgentScope` 作为领域层 facade，但底层必须拥有一个不透明、按对象 identity 比较的 `ScopeKey`。字符串 `agentId`、`presetId` 和 `descriptor.id` 只能用于诊断、持久化 lineage 和日志，不能单独充当事件路由身份。

同一个 live Agent 必须同时拥有：

- 一个唯一的公开 `agentId`，例如 `main:<sessionId>` 或随机 child id；
- 一个只属于该 Agent 实例的 `ScopeKey`；
- 一个绑定到该 `ScopeKey` 的 Agent subject；
- 一个由该 Scope 拥有的资源清理边界。

`descriptor.id` 是静态 Agent/Preset 身份，不能用作多个 live Agent 共用的 scope id。

### 2.2 父子关系同时支撑两种相反方向

Scope parent chain 只有一份，供两种消费方使用：

```text
runtime
└── preset（可选）
    └── agent
        └── child-agent
```

调用 `parent.child()` 时，`scopeParent(child) = parent`，child 拥有独立 `ScopeKey`；调用 `isolatedChild()` 则不建立 parent link。生产 Subagent 使用 `lease.scope.child()`，不能从这条原语规则推导出它继承父 Agent 的注册。

注册表沿链向下继承：子 Scope 看见祖先贡献，最近 Scope 对同名项具有 shadow 优先级。事件准入沿链向上扩展：事件发给某个 Scope 时，该 Scope、所有祖先 Scope 和无 Scope listener 可以收到；兄弟 Scope、祖先 Scope 的事件不会反向进入子 Scope。

| 方向 | 规则 |
|---|---|
| 注册/能力可见性 | parent → child；child 可读祖先，child-local 可 shadow |
| 事件监听准入 | child event → parent listeners；只向祖先扩大，不向兄弟或后代扩大 |
| 生命周期所有权 | registration → 注册它的 Scope；child dispose 不释放 parent registration |

这三个方向必须由同一份 Scope parent relation 驱动，不能分别维护三张不一致的树。

### 2.3 Scope 不等于安全边界

Scope 只约束同进程受信任插件的注册可见性、事件路由、资源所有权和 Agent subject 关联。文件、网络、credential、sandbox、Host capability 和跨进程权限仍由 Host ceiling、Tool Runtime、Approval 和 Browser Bridge 负责。把 `AgentScope` 传给一个插件，不表示该插件自动获得或失去任意 Cordis Service。继承只对明确采用 Scope-aware API 的注册表、事件 carrier 和 Effect ownership 生效，进程全局变量和未声明的 Host capability 不随 parent Scope 复制。

### 2.4 Agent subject 和 Scope carrier 必须成对出现

所有 Agent-subject event 必须同时表达 payload 中的真实 Agent subject 和 dispatch 使用的 Scope carrier，两者必须由同一个 Agent 实例创建。插件不能传入一个 Agent，再使用另一个 Agent 的字符串 scope id 进行 dispatch。subject 与 carrier 不一致的调用被拒绝。如果某类跨进程或远程 Agent 做不到这一点，它的事件必须改用 registry/session subject 或显式 wire identity，不能伪装成 scoped Agent event。

### 2.5 继承矩阵

下表描述通过 `parent.child()` 创建的库级 child Scope；生产子 Run 绑定自己的 Harness Scope，不自动继承父 Agent 注册。“继承”只适用于明确采用 Scope-aware 机制的能力：

| 能力或对象 | 普通 child 默认行为 | 说明 |
|---|---|---|
| Scope-aware listener / registry contribution | 继承可见性 | child 有本地 shadow；parent 不被 child 污染 |
| Agent event admission | 向 parent 祖先准入 | payload 仍携带 child Agent subject |
| Prompt / Tool contribution | 继承后重新求 effective view | child restriction、deny 和 Host ceiling 仍然生效 |
| Cordis Service | 不自动复制或变成独立实例 | 只有该 Service 自己声明 Scope-aware contract 才参与 |
| Session / writer / conversation | 不共享 | child 使用独立 Session 和模型输入边界 |
| credential / approval / Host capability | 不共享权限凭据 | child 必须重新解析并受 Host ceiling 约束 |
| cancel relationship | parent → child 传播 | child 不能反向取消 parent |

`isolated child Scope` 是显式的例外模式：它拥有独立 ScopeKey，但不绑定 parent Scope，因此不读取 parent-local Scope contribution；它仍然保持独立 Agent、Session、lineage 和资源所有权。

## 3. Scope 生命周期

### 3.1 创建

Scope 由创建者在一个仍然 active 的 Cordis Context 下 mint，得到 `ScopeKey`、`ScopeIdentity`（诊断和 lineage 数据）、带 scope tag 的注册 Context、可等待的 async disposer 和可选的 parent Scope。

通过该 Context 注册的 listener、registry contribution、timer、subprocess lease 和其他 Effect 必须由该 Scope 拥有。ActSpace 的 `scopeContext(context, key, scope.disposer)` 会把 Cordis listener 的 remove handle 纳入 Scope disposer；未传 owner disposer 的只读 carrier 只负责路由，不宣称拥有注册生命周期。注册成功前不得发送会让外部观察者误以为已生效的通知。

### 3.2 Agent setup 与 publication

Agent 创建采用两个阶段：

```text
mint unpublished Scope
  → 注册 Prompt / Tool / policy / listener / cancel chain
  → 校验 required capability 和有效工具集合
  → publication point：发布本次 Run 的 live Agent identity（Session 已由 Host 打开）
  → 发出生命周期通知
```

setup 失败清理本次 unpublished Scope；成功发布的 Agent Handle 在 Run 结束时撤销。Session 属于 Host，不能因本次 Run 的 Scope 释放而销毁用户会话。

### 3.3 dispose 与 quiescence

Scope dispose 幂等且可等待，并发调用共享同一个 Promise。[实际次序](../../../packages/core/scope/src/disposer.ts)是：

1. 进入 `quiescing`，不再接受新注册和新的 lease；
2. 逆序执行全部 disposer：撤销监听和注册，释放 child Scope；
3. 等待已取得的 lease（干预调用、stream、tool）归零；
4. 进入 `disposed`。

监听和资源在在途调用结束之前就已撤销。需要「先静止、再撤销」的调用方要自己先停下工作，例如子智能体管理器先 `quiesce()` 并 `waitForIdle()` 再释放 Scope。emit 通知不持有 Scope lease，其异步工作由监听插件单独管理。

父 Scope dispose 必须包含其 child Scope 的清理，但 child Scope dispose 不能影响父 Scope 或兄弟 Scope。

## 4. 注册表语义

Scope-aware registry 需要同时支持 global layer、exact-scope layer 和沿 parent chain 的 effective view。

### 4.1 可见性

- global contribution 对所有 Scope 可见；
- exact-scope contribution 只在其 Scope 及后代 Scope 的 effective view 中可见；
- 同名项按 `global → 最远祖先 → 最近 Scope` 顺序合并，最近者胜出；
- parent 不会因为 child 注册了同名项而改变自己的 view；
- 只允许领域规则定义是否可 shadow，不能让通用 Scope 原语静默覆盖 required core contribution。

### 4.2 约束与限制

权限限制、只读工具集和 Host ceiling 不是普通 shadow。它们必须按领域规则组合，默认只能收窄，不能通过 child Scope 或 Preset 把父级 deny 重新放宽。

因此，parent Scope 的工具 contribution 可以被 child 看见，但 parent Agent 当前“有效工具集合”不能直接当作 child 的权限证明。child 的最终工具集仍需重新经过 Host ceiling、Profile/Preset contribution、父级 deny、child restriction、Approval 和 ToolRuntime policy 计算。

## 5. 事件准入语义

### 5.1 事件分类

| 事件主体 | dispatch carrier | 典型事件 | Scope 规则 |
|---|---|---|---|
| Agent | 目标 Agent carrier | `agent/*`、[Cordis 事件 ABI](agent-spec-cordis-event-abi-and-eventhub-retirement.md) 中定义的干预点 | 当前 Agent、祖先和 global listener 可见 |
| Session | Session carrier 或 owner Scope | `session/*` | 按 Session owner 规则过滤 |
| Registry | Registry subject | tool/provider registry events | 按事件契约，可保持 global |
| Runtime | 无 Scope 或 runtime carrier | boot、shutdown、diagnostics | 不自动进入 Agent child Scope |

不是所有事件都应该带 Agent scope。事件声明必须明确它的 subject、carrier、dispatch mode 和 failure policy。

### 5.2 调度模式

Scope 只负责准入，不改变事件调度模式，也不得把真正的 `waterfall(next)` 降级为简单的 payload 顺序变换。各事件的分发模式见[Cordis 事件 ABI](agent-spec-cordis-event-abi-and-eventhub-retirement.md)。Cordis 的 `emit` 本身不隔离监听器的异常，通知监听要用 `containNotification` 包装。

### 5.3 Scope admission 算法

对目标 Scope `S` dispatch 时：

1. 无标签 listener 始终可见；
2. 标签为 `S` 的 listener 可见；
3. 标签为 `S` 任一祖先的 listener 可见；
4. 标签为 `S` 的子孙、兄弟或无关分支的 listener 不可见；
5. `{ global: true }` 仅在事件契约允许时绕过过滤。

事件流向可以表示为：

```text
child-agent event
  → child-agent listener
  → parent-agent listener
  → preset listener
  → global listener
```

它不是传统的异常冒泡：listener 的注册、优先级和错误处理仍由 Cordis event system 决定。

## 6. Agent fused dispatcher

Agent 事件的公共 dispatch 入口必须是一个把 subject 和 scope carrier 融合起来的 dispatcher。它至少保证：

- 调用者只提供事件 payload 的业务字段，Agent subject 由 dispatcher 注入；
- dispatcher 在创建时捕获目标 Agent 实例和其 Scope carrier；
- 当前 fused dispatcher 的 `emit`、`serial`、`waterfall` 复用同一个 carrier；`parallel` 是 Cordis 原生能力，不是当前 Agent dispatcher 的公开方法；
- payload 中若存在不同 Agent identity，调用立即失败或被安全覆盖；
- Agent dispose 后 dispatcher 不再接受新 dispatch。

dispatcher 不是第二个事件总线，也不拥有 listener registry；它只是把 Agent subject、Scope route 和 Cordis Context 绑定成一个不可错配的调用面。

## 7. Agent 与 Subagent 集成

### 7.1 main Agent

main Agent 的 scope identity 必须基于 live Agent instance，诊断 id 使用 `main:<sessionId>`。同一个 `MAIN_AGENT_DESCRIPTOR` 可以用于多个 Session，但不能让这些 Session 共享一个 Scope carrier 或 scoped listener。

### 7.2 child Agent

生产 child Agent 使用独立 Harness lease 的 Scope 作为 parent，创建独立的：

- child Scope key；
- child Agent identity；
- child Session；
- 后台通知 Inbox、Prompt/Tool effective view 和取消链；主用户队列归 TaskLedger，详见 Task/Run 规范。

child 看到其 Harness Scope 的贡献，工具集合另与父 Agent 显式下放的上限取交集。父 Agent 的局部 listener/contributor 不会自动进入另一 Harness；父子取消、workspace 和 Session lineage 仍保留。child 不共享父 conversation、writer、credential object 或 Agent identity。

生产路径必须取得租约。`acquireForScope` 从父 Scope 解析 `harnessId` 和 `generationId`，子 Run 自行释放租约。Scope 原语只决定本地继承关系，不能用来选择另一个 Harness 或绕过租约。

### 7.3 lineage 与 Scope 的边界

`parentSession`、`parentCallId`、`delegationDepth` 和 `lineage` 是持久化/诊断事实；Scope parent 是进程内路由和生命周期关系。两者必须关联，但不能用 Session lineage 代替 live Scope，也不能把 Scope parent 写成模型可见的权限证明。

## 10. 不变量

1. 两个独立 main Agent 使用同一 descriptor 时，listener 不串线。descriptor id、preset id 变化或复用不改变 live Scope identity。
2. parent listener 可以收到 child Agent event，child listener 收不到 sibling event。
3. child registry 可读取祖先贡献，最近 Scope 的 shadow 生效。parent view 不被 child 污染，child dispose 不删除 parent 或 sibling 的贡献。
4. unpublished setup 失败不会发布半配置 Agent。
5. Scope 路由不是权限旁路：parent 的工具 contribution 可被 child 发现，但 parent 的 deny、Host ceiling 和 Approval 不能被 child Scope 或 Preset 放宽。
6. 生产 child 与父 Run 同代、租约独立释放，受父权限上限和取消约束，保持唯一 live Agent identity。
7. 不另建第二套 Scope 树。任何未声明为 Scope-aware 的 Cordis Service 不随 child Scope 自动继承。
