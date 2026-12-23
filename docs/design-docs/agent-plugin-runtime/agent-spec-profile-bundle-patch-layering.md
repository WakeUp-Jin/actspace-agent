# Profile / Bundle / Patch 分层规范

> 当前分层。Host/Profile 与可选择的 Harness 组合有不同生命周期；不得把运行中切换选择误写成重启整个 Host。

## 1. 决策摘要

```text
Profile
  → Ordered Bundles
  → Profile Patch
  → Home Patch
  → Invocation Patch
  → Host Capability Ceiling
  → ResolvedComposition
  → BootManifest
  → Cordis Loader
```

`ResolvedComposition / BootManifest` 描述已解析的组合。`cordis.yml` 负责传递加载配置，实际挂载还受 [Boot 输入](../../../packages/core/runtime/src/startup/boot.ts)和可用端口限制。不能只看组合摘要或配置文件推断某个插件已运行。

## 2. 解决的问题

早期 P1-C 实施前，仓库已有 `@actspace/bundle`、`@actspace/composition` 和 `createProfileComposition()`，但 Boot 同时看 `ResolvedComposition` 和静态 `cordis.yml`。这会产生“digest、diagnostics 和实际 Loader tree 不一致”的风险，也让 Patch 无法完整表达最终启动事实。

现已将 Profile/Bundle/Patch 收敛为唯一解析过程，所有 Host 消费同一份结果；下面规定当前契约。

## 3. 三层定义

### 3.1 Profile

Profile 是命名的运行配方，只选择顺序和覆盖策略：

```ts
interface Profile {
  id: string
  runtimeContract: "actspace.runtime.v2"
  orderedBundleIds: readonly string[]
  patch?: Patch
}
```

Profile 不包含已激活的 Service 实例，不保存 Host credential，不直接执行模块。

### 3.2 Bundle

Bundle 是可审计、可分发的 Entry/Manifest 集合：

```ts
interface Bundle {
  id: string
  version: string
  manifests: readonly PluginManifest[]
  provenance: string
}
```

Bundle 只描述默认代码、Codec、Behavior、Service、事件、Host capability 和默认 config。一个 Bundle 不能隐式读取另一个 Bundle 的私有配置。

### 3.3 Patch

Patch 只按稳定 Entry id 操作：

```ts
type PatchOperation =
  | { id: string; kind: "replace"; target: string; artifactId: string; manifestEntryId: string; optional?: boolean }
  | { id: string; kind: "insert"; entry: CompositionEntry; after?: string; optional?: boolean }
  | { id: string; kind: "replace-config"; target: string; config: JsonValue; optional?: boolean }
  | { id: string; kind: "disable" | "remove"; target: string; optional?: boolean }
```

Patch 不做隐式 deep merge，也不按包版本、数组位置或模块路径猜测目标。[应用操作](../../../packages/composition/composition/src/patch.ts)时，必选目标或插入锚点缺失会抛错。可选目标未找到会向 `patchResults` 写入 `skipped`，可选 `insert.after` 锚点未找到则直接跳过，没有结果项。这两种跳过都不能靠查 `warnings` 来确认。

## 4. 唯一解析结果

`ResolvedComposition` 保存 Profile/Bundle/manifest、Entry、admission、Patch 结果、Host ceiling、诊断及配置摘要。`BootManifest` 在其上要求 `loaderConfig` 和 `startupRequirements`。准确字段与可选性由 `packages/composition/composition/src/types.ts` 定义，不在文档重复维护另一份接口。

[组合摘要](../../../packages/composition/composition/src/compose.ts)的输入是 Profile ID、各 Bundle 的 ID 与版本、解析出的条目、服务和编解码器准入结果、Patch 结果、排序后的 Host 能力、Loader 配置和启动要求。`digest` 不直接覆盖完整 Manifest。后续 Boot 合并的禁用项与 Host 产物替换不在此摘要的覆盖范围内。只读结果创建后不可修改，也不能在 Boot 中重新解析同一输入得到另一份配置。

实际排查时还要检查两份禁用列表。

- `disabledHostEntries` 作用于 Host 清单。Boot 校验 ID，缺少方法端口时会补入工作区和连接条目，缺少订阅凭据端口时会补入订阅组。
- `disabledHarnessEntries` 汇合工具补丁禁用项、缺必需能力的可选项，以及 Host 的 `disabledPlugins`。未传后者时取清单中默认关闭的 Harness 条目。主 Agent 形态随可用条目调整。

## 5. 组合顺序和单调性

```mermaid
flowchart TD
  P[Profile] --> B[Ordered Bundles]
  B --> PP[Profile Patch]
  PP --> HP[Home Patch]
  HP --> IP[Invocation Patch]
  IP --> C[Host Capability Ceiling]
  C --> R[ResolvedComposition]
  R --> M[BootManifest]
  M --> L[Cordis Loader]
```

固定顺序：

1. 读取 Profile 并展开 `orderedBundleIds`。
2. 校验 plugin id、Entry id、manifest schema 和 Bundle provenance。
3. 依次应用 Profile、home、invocation Patch。
4. 应用 Host capability ceiling；只能减少能力，不能创造 Host capability。
5. 检查 required Entry/Service/Codec、inject cycle、frontend required 和冲突。
6. 生成 `ResolvedComposition`、脱敏 diagnostics 和 digest。
7. 将同一结果交给 Trusted Boot 和 Cordis Loader。

禁止：

- Loader 再读取一份未经过 composer 的生产插件列表；
- Host 根据自己的数组顺序补装 core plugin；
- Patch 绕过 required capability 或 frontend ceiling；
- 通过启动补丁直接改写已发布的组合。Harness 的运行期更新另走第 10 节的接口。
- 为 CLI、桌面管理的服务或测试分别维护生产插件表。

## 6. `cordis.yml` 的定位

`cordis.yml` 有两种允许用途：

1. **Authoring source**：作为 Profile/Bundle 的声明输入，被 Composer 解析成 `ResolvedComposition`。
2. **Loader transport**：当 Cordis Loader 只接受文件路径时，由 Boot 根据已解析结果生成一次受控的、不可变的 Loader config，再通过同一个 Loader 加载。

它不再是独立的运行时真源。`packages/core/runtime/cordis.yml` 由 `scripts/generate-plugin-loader.mjs` 从插件清单（`packages/core/runtime/src/plugin-catalog.ts` 的 `PLUGIN_CATALOG`）生成，文件头注明勿手改；`apps/cli/cordis.yml` 和测试 fixture 必须明确标注其角色，其中的条目须在清单里或在清单的“默认组合之外”名单里；默认 CLI 不得出现“Composition digest 来自 A、Loader entries 来自 B”的组合。

## 7. Host capability ceiling

Host 先声明 capability ceiling，再由 Composer 做 admission：

```text
host.required 缺项 + 必选 Entry → 启动失败
host.required 缺项 + 可选 Entry → 跳过该条目
host.optional 缺项 → 不因此禁用整个条目，按插件约定降级
frontend.required=true   → 组合阶段固定前端不支持时，必选条目失败，可选条目告警并跳过
frontend.required=false  → 忽略并告警，不执行插件前端代码
```

[Harness 兼容检查](../../../packages/composition/composition/src/harness-compatibility.ts)单独校验参与装配的条目，要求插件前端时直接拒绝。Host 能力上限只能收紧，补丁不能授予 Host 未提供的能力。

## 8. Service / Codec admission

Composer 不创建 Service 或 Codec 实例，但必须产出 admission 证据：

- 每个 required Service 有唯一 Provider；
- `provides/injects` 与 Service Definition 一致；
- Durable Codec 在 Behavior activation 前可被发现；
- Codec owner、criticality、version 和 namespace 合法；
- required provider 缺失时 Boot fail closed；
- optional provider 缺失时记录 degraded/skipped 状态。

这样 Session decode 不依赖一个尚未激活、但可能需要读取 Session 的 Behavior 插件。

## 9. Runtime / Host 边界

```text
Host Adapter
  ├─ 准备 Host ports 和 capability ceiling
  ├─ 选择 Profile / Bundle / Patch 并解析 Composition
  └─ 调用生产 Runtime Boot（显式 configPath + composition）

Runtime Boot
  ├─ codec discovery、创建 Cordis root 和 Loader
  ├─ 校验 transport、settlement 和 startup candidate
  └─ 发布 BootedRuntimeProfile

Host 消费 Profile Context
  ├─ headless.runner：单次任务
  └─ host.application：独立服务向 Desktop、Web 等客户端提供协议操作
```

组合事实保持不可变；启动结果只持有 Context、root、manifest、state/diagnostics、restart 通知与 shutdown，不持有通用 Session/run API。Context 可由受信任的同进程调用方使用，不跨 IPC/renderer。唯一生产 BootedRuntimeProfile 的边界见 [Runtime 文档](agent-target-runtime-architecture.md)。

## 10. 简单 Patch 与组合切换

Patch 将旧定义变为完整的新定义。校验通过后，启动时挂载和运行中更新分别处理。

### 启动选择与失败范围

1. [启动器](../../../packages/composition/boot/src/launcher.ts)读取 `approved.json`，按 `pending → approved → last-good → builtin` 选择可用候选，跳过缺失或标记为已崩溃的提交。关闭自定义插件时直接使用内置组合。批准状态损坏时移走损坏文件并退回内置组合。
2. [Harness Control](../../../packages/harness-evolution/harness-control/src/service.ts)基于内置定义装配选中的补丁。`pending` 失败交回启动流程处理。其他层级可跳过失败的包及受影响的依赖者并重试，剩余覆盖仍失败时可以仅挂载内置组合。查 `startupReport` 确认实际跳过的包与回退原因。
3. [选择日志](../../../packages/harness-evolution/harness-control/src/selection-store.ts) `selections.jsonl` 记录执行版本。重新挂载时，实际 `executionDigest` 与该 ID 的最新记录一致就复用 revision，变化才追加启动记录。该日志无法打开会阻断所有 Harness，只有 `STORE_LOCKED` 会在重试启动时重新尝试打开。
4. `main` 底座挂载失败阻断 `main`。其他 Agent 的 Harness 独立装载，失败后可在之后的 `ensure` 或 `acquire` 重试。检查 `inspect().blocked` 和诊断时区分全局错误与单个 ID 的错误。

### 代次、租约与原地更新

[代次管理器](../../../packages/composition/boot/src/harness-generations.ts)对同一个 ID 只保留一个当前代。已有租约时不能卸载，已经挂载时不能再恢复另一代。`main` 随服务重启重新挂载，其他 Harness 可以空闲卸载后重新挂载。子 Run 沿父 Scope 确定同一代，另取独立租约。

`applyInPlace` 在当前代替换变化项。成功时保留 `generationId`，推进 revision。正在执行的 Loop 保持原实例。若选择日志追加失败，会尝试恢复原条目表，应检查失败诊断。外部副作用无法靠替换条目撤销。

[生效时机判定](../../../packages/harness-evolution/harness-repo/src/composition.ts)取整组变更中最晚的时机。普通工具按 `next-step` 在后续步骤可见。内核、上下文来源、插件编写插件自身和提供其他插件所依赖服务的条目等到 `idle`，即该 Harness 没有租约。Host 条目要求 `restart`。codec、共享服务和 Host 契约变化须经兼容检查与重启。审批见[修改检查与上线](../自进化的方案设计/V4-02-自我改进-修改检查与上线.md)，底层接口见[修改流程与生效](../自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)。

## 11. 验收标准

1. CLI 单次任务、独立 Host 和测试 fixture 按同一组合契约进入 Loader，另核对禁用列表及 Host 端口。
2. `digest` 反映组合阶段输入的变化。实际加载状态另按第 4 节核对。
3. required/optional capability、frontend、Service conflict、Codec discovery 和 Patch target 行为有测试。
4. 生产默认路径不使用 `serviceValues`、手工 core activation 或第二份插件列表。
5. `cordis.yml` 的 authoring/transport 角色在文件和 diagnostics 中可识别。
6. Host 重启边界、原地替换失败换回旧条目表、空闲后才替换有 contract tests。
7. CLI 单次无头 `run` 的 boot → submitTask → Run settlement → flush → dispose 回归通过。

## 12. 回退和非目标

不用 Patch 迁移 Session 数据或替换正在执行的 Loop。Loader 如需文件，Boot 提供受控配置，业务层不另行维护激活列表。

## 13. 参考

- [DSH 风格 Runtime 插件组装规范](agent-spec-dsh-plugin-assembly-and-agent-startup.md)
- [插件 Runtime ABI](./agent-spec-plugin-runtime-abi.md)
- [核心 Service 分层规范](./agent-spec-package-layout-and-plugin-packaging.md)
- `packages/composition/bundle/src/index.ts`
- `packages/composition/composition/src/compose.ts`
- `packages/core/runtime/src/profiles/composition.ts`
- `packages/core/runtime/src/startup/boot.ts`
- `apps/cli/src/runtime-v2/host-adapter.ts`
