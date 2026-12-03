# R8：新增 packages/space/* 与 packages/im/* 的登记、检查与范例

仓库：/Users/wakeup-jin/.herdr/worktrees/actspace-agent/multe-agent-v1（以下路径相对仓库根）。以代码为准，已读 AGENTS.md、packages/README.md 第 4 节「新增一个插件」。

## 1. 登记清单

### 1.1 自动覆盖的（不用单独登记）
- pnpm workspace：`pnpm-workspace.yaml` 是 `apps/*` + `packages/*/*`，新目录 `packages/space/<包>`、`packages/im/<包>` 自动纳入，不用改。
- 工具链版本：包内 `typescript` / `vitest` / `@types/node` 等一律写 `"catalog:"`（由 `scripts/check-package-boundaries.mjs` 第 67 行拦截直接写版本号）。

### 1.2 每个新包都要做
- 目录名 = 包名去掉 `@actspace/`（例 `packages/space/roster` -> `@actspace/roster`）。恰好两级。
- 包内文件（范例 `packages/background-tasks/background-tasks/`）：`package.json`、`tsconfig.json`（`extends ../../../tsconfig.package.json`，rootDir src，outDir dist，exclude src/test）、`tsconfig.build.json`、`src/`、`src/test/`。
- `package.json` 的 `exports`：库包只要 `.`；插件包要 `.`、`./manifest`、`./plugin`（有 Codec 再加 `./codec`）。
- 插件包必须有 `src/manifest.ts`（含中文 `display`）、`src/plugin.ts`、`lifecycle.test.ts`（或 spec）。缺任一项 `check-package-boundaries.mjs` 第 43-46 行报错。
- 新能力目录要有 `packages/space/README.md`、`packages/im/README.md`：frontmatter 含 `description`、`kind: "package-group"`，包表每个包一行，类别（全局/会话/库）和默认开关与插件清单一致。
- `packages/README.md` 第 2 节「能力目录」表加两行（目录、职责、包数、类别）。`scripts/check-package-readmes.mjs` 会核对目录数和包数。
- 依赖：只写公开 exports，不能深导入别的包 `src`；不能成环（含 devDependencies）；包不能依赖 `apps/*`。

### 1.3 tsconfig references（生成的，不手写）
- `tsconfig.build.json` 的 `references` 由 `scripts/generate-desktop-build-graph.mjs` 生成（`pnpm check:desktop-build-graph` 校验）。它从根 `@actspace/runtime`、`@actspace/client` 出发沿 `dependencies` 遍历，所以：包要想出现在构建图里，必须被 runtime 依赖。
- 写完依赖后运行 `node scripts/generate-desktop-build-graph.mjs` 更新各包 `tsconfig.build.json` 和根 `tsconfig.desktop-deps.json`（均已纳入 git，77 个 tsconfig.build.json）。
- 手动要改的一处：`packages/core/runtime/package.json` 加依赖；`packages/core/runtime/tsconfig.build.json` 的 references 由生成器补。

### 1.4 插件目录 / catalog
- `packages/core/runtime/src/plugin-catalog.ts` 的 `PLUGIN_CATALOG`：每个插件一行 `{ id, manifest, module: "@actspace/<包>/plugin", loaders: host | harness | ["host","harness"], directory, codec?, admitOnHost? }`，顺序即加载顺序（Host 行在前，Harness 行在后）。
  - roster / space / space-board / subscription / im-*：`loaders: host`（全局），manifest `display.scope: "global"`。
  - tool-space：`loaders: harness`（会话），`display.scope: "session"`；若需要 Host 准入它的 manifest 再加 `admitOnHost: true`（同类参考 sandbox 系列）。
  - `scripts/check-plugin-catalog.mjs`：`display.scope` 必须与 loaders 一致（含 host -> global）；module/codec 可解析；有 `src/plugin.ts` 的包必须在 catalog 或 `PLUGIN_PACKAGES_OUTSIDE_DEFAULT`；若导出 `inject` 数组，必须与 manifest `behaviors[0].injects` 一致（运行时服务的 `export const inject = [...]` 要和 manifest 的 `injects` 对上）。
  - 若 `im-*` 来源插件不想进默认组合，改登记到同文件的 `PLUGIN_PACKAGES_OUTSIDE_DEFAULT` 并写明原因。
- 同文件顶部要 import 各包 manifest；`core/runtime/package.json` 依赖对应包；`core/runtime/src/manifests.ts` 与 `default-harness.ts` 的 `DEFAULT_HARNESS_SHARED_SERVICES` 是 Host 服务转进 Harness 的名单（见 2.3）。
- 生成：`pnpm --filter @actspace/runtime build && pnpm generate:plugin-loader && pnpm gen:contract-matrix`，更新 `core/runtime/cordis.yml` 和契约矩阵 `docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md`。`check:packages` 里还有 `generate-plugin-loader --check`、`generate-shared-modules --check`、`generate-actspace-docs --check`。

### 1.5 contract-matrix source-registry
- `scripts/contract-matrix/source-registry.mjs`：`MANIFEST_PATHS`（第 25 行起）加每个带 manifest 的包的 `packages/<目录>/<包>/src/manifest.ts`；`PACKAGE_PATHS`（第 101 行起）加每个包的 `package.json`（库包如 roster 若无 manifest，只进 PACKAGE_PATHS）。
- `scripts/test/contract-matrix.test.mjs` 第 54-69 行断言这两个列表与磁盘上的包/manifest 完全相等，漏一个测试就失败。

### 1.6 package-boundaries 与依赖方向规则（`scripts/check-package-boundaries.mjs`）
- 路径必须恰好 `packages/<能力>/<包>`；目录名等于包名去 `@actspace/`（第 181-182 行）。
- 叶子包必须声明 `type`；插件包要有 manifest/plugin/lifecycle 测试；`./codec` 与 `src/codec.ts` 互相对应。
- 不得成环（含 dev/optional/peer）；可复用包不能依赖 app（第 184 行）；app 之间不能互依；不得出现通用 `@actspace/harness` / `@actspace/plugins` 包名。
- 禁止深导入 `@actspace/*/src/...`；`packages/util/shared/src/ipc/` 的桌面 IPC 类型只允许 `apps/*`、`packages/client/*`、`packages/host/*` 使用。
- README 约定的方向规则：能力之间只依赖接口包（不依赖实现包）；实现包的生产依赖只出现在装配层 `core/runtime`、`host/agent-host`、`harness-evolution/harness-control`；没有能力包依赖 `host/*`；`core/runtime` 是总装配点；只经 `cordis-adapter` 接触 Cordis。
- 对新包的含义：tool-space（会话）依赖 `space` / `space-board` / `roster` 的接口（库）而不是反过来；`subscription` 依赖 `im-*` 的接口约定，来源插件不要被 `subscription` 直接依赖实现；roster/space/space-board/subscription 不要依赖 `tool-space`。若需要双向，抽出契约包或经服务 `serviceView` 取用。

### 1.7 check-package-cutover 与 plugins/ 例外
- `scripts/check-package-cutover.mjs` 第 82 行：源码文本里出现 `plugins/` 或 `plugins\`（去掉相对导入后）且不在 `bundlePluginFiles`、`pluginReferenceFiles` 里的文件，记为 `genericPlugins` 违例；`--strict` 时 CI 失败。
- 提交 0c4446e9 的 diff 只做了一件事：往 `bundlePluginFiles`（第 19-51 行的 Set，写仓库相对路径）里加了 V3 新文件（`context-change-model.test.ts`、`context-review.ts`、`context-review.test.ts`、`context-flow.test.ts`）；另改了 `packages/harness-evolution/plugin-manager/src/test/pipeline.test.ts` 的测试超时。
- 对 Space 的含义：新包的源码或测试里只要字面写到 `harness/repo/agents/...` 之外的 `plugins/` 路径（例如 `agents/<id>/plugins/`、`.../plugins/<name>`）就会触发，要么避免这种字面量，要么把具体文件路径加进 `bundlePluginFiles`。另外 `retired` 里的 `kairos:`、`plugins:fs-watch:`、`/eval`（非测试文件）、`@actspace/agent-core` 也不能出现。
- 同脚本还禁止 `@actspace/agent-runtime` 字符串（第 76 行，除脚本自身）。

### 1.8 其他会被碰到的检查（`pnpm check:packages` 之外）
- `pnpm check:home-layout`（`scripts/check-home-layout.mjs`）：源码里不能手写主目录子路径，同一个 `join(`/`resolve(` 里不能既有 `dataRoot` 又有 `HOME_LAYOUT` 值的字符串字面量。新目录（agents、spaces）要先在 `packages/util/shared/src/home-layout.ts` 的 `HOME_LAYOUT` 加键，再用 `homePath(dataRoot, "<键>", ...)`。
- `pnpm check:service-access`（`scripts/check-service-access.mjs`）：取服务只用 `serviceKey<T>(id)` / `serviceView<T>(id)` + `getService` / `requireService`，不能 `ctx.get?.("id") as T`，不能 `ctx.provide("id", ...)` 注册有定义的服务；视图（`serviceView`）必须是导出常量，并在 `packages/core/runtime/src/startup/service-views.ts` 里有 `Covers<真实服务, ServiceOf<视图>>` 对照行（视图用于「取用方不能依赖提供方」时，例如 tool-space 取 roster）。
- `pnpm check:plugin-identity`、`check:harness-events`（监听干预点用 `onHook`）、`check:core-events`（写 core Session 事件用 `coreEvent`）、`check:hot-path-reads` / `check:scale-tests`（消息投递、事件流水属高频路径：工作量不能随会话长度增长；JSONL 全文读取要入 `scripts/hot-path-reads-baseline.json` 或避免）、`check:ipc-channels`（加 IPC 时）。
- 其他同步项：`docs/design-docs/index.md` 唯一索引、`docs/histories/` 记录、`check:docs`。

## 2. 范例：「运行时全局服务 + 会话侧工具 + 补充上下文」= 后台任务

三件套，最适合照抄：
- 服务（库）：`packages/background-tasks/background-tasks/`（`src/registry.ts`、`types.ts`、`notification.ts`；无 plugin）。
- 会话侧工具（插件）：`packages/background-tasks/tool-background-tasks/`（`src/manifest.ts`、`plugin.ts`、`tools.ts`）。
- 补充上下文（插件）：`packages/context/context-background-tasks/`（`src/manifest.ts`、`plugin.ts`、`source.ts`）。
- 目录 README 范例：`packages/background-tasks/README.md`。

### 2.1 服务在哪创建
- 注册表 `BackgroundTaskRegistry` 是在 `packages/core/runtime/src/harness/agent-runtime-plugin.ts` 第 70 行由 agent-runtime 插件构造（传入 texts、`openSession`、`wake`、`onError`），第 79 行加入会话 pin，第 228 行 dispose。
- 在 `packages/core/runtime/src/startup/boot.ts` 第 176 行，把它包成 Host 端口 `[BACKGROUND_TASK_HOST_SERVICE]: createBackgroundTaskHost(() => runtime.backgroundTasks)`（晚绑定：运行时起来之后才有），放进 `providedHostServices`。
- 服务 id 常量与 key 在库包里导出：`BACKGROUND_TASK_HOST_SERVICE = "actspace.host.background-tasks"`、`BACKGROUND_TASK_HOST_PORT = serviceKey<BackgroundTaskHost>(...)`（`registry.ts` 第 238-244 行）。
- 转进 Harness：`packages/core/runtime/src/harness/default-harness.ts` 第 38-40 行的 `DEFAULT_HARNESS_SHARED_SERVICES` 名单含 `actspace.host.background-tasks`；`core/runtime/src/manifests.ts` 第 40 行 agent-runtime manifest 的 `injects` 也含它；可选的 Host 服务另在 `OPTIONAL_HOST_SHARED_SERVICES`。

### 2.2 工具怎么拿到服务
- `tool-background-tasks/src/plugin.ts`：`getService(ctx, TOOL_RUNTIME_SERVICE)` + `getService(ctx, BACKGROUND_TASK_HOST_PORT)`，缺一个就 throw；`registerBackgroundTaskTools(tools, tasks)` 注册 `task_list`/`task_output`/`task_stop`，`ctx.provide?.("tools.background-tasks", ...)`，`ctx.effect` 里 dispose。
- manifest：`display.scope: "session"`、`injects: ["context.texts","tools.runtime","actspace.host.background-tasks"]`、`contributions.tools`、`contributions.services`。
- catalog 行：`{ id: "background-tasks", manifest, module: "@actspace/tool-background-tasks/plugin", loaders: harness, directory: "background-tasks" }`（plugin-catalog.ts 第 154 行）。

### 2.3 补充上下文（ContextSupplement）怎么挂
- `context-background-tasks/src/source.ts`：`createBackgroundTasksSource(tasks, getText)` 返回 `ContextSource`（`id`、`owner`、`order: 15`、`criticality: "optional"`、`fields: ["supplements"]`、`get(context, write)`），写入 `supplements: [{ id, owner, text, sourceEventSeq: -1, afterEventSeq: -1 }]`；每轮按 `context.request.turnId` 缓存文本。
- `apply(ctx)`：注册文本（`requireTextsService` + `TEXTS`，`ctx.effect(() => texts.register(entry))`），再 `publish(ctx, "background-tasks", () => createBackgroundTasksSource(...), ["main"])`（`publish` 来自 `@actspace/context-assembly`；第三参 `["main"]` 表示只给主 Agent，子智能体不挂）。
- manifest `injects: ["context.texts","context.assembly","actspace.host.background-tasks"]`，`contributions.services: ["context.source.background-tasks"]`。
- 结束时写一条收尾文本而不是删除，保持 prompt cache 前缀有效（注释里说明）。
- 系统提示段（给 tool-space 的「系统提示段」）范例：`packages/side-chat/side-chat/src/plugin.ts`，通过 `PROMPT_HOST_PORT` 的 `extensions.registerMainSession(sessionId, { id, owner, order, criticality, fields: ["system"], get(_, write) { write({ system: { sections: [...] } }) } })` 给某条会话挂系统提示段；用 `ctx.on("session/created" | "session/disposed", containNotification(...))` 监听会话生命周期，并按 `session.runtime` 视图（`serviceView`）读 header。

### 2.4 纯 Host 全局服务（没有会话侧）的范例
- `packages/harness-evolution/harness-engineer/src/plugin.ts`：`export const inject = [...]`；`serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession)` 取 dataRoot；`new AgentApplication(ctx, "<name>")` 走和 CLI 一次性运行相同的 `createMainSession`/`submitTask`；`provide` 服务 `harness.evolution`。manifest 是 `loaders: host`。
- 会话与 Agent 互动的现成入口：`packages/core/agent-service`（`AgentApplication`）。「叫醒」范例：`BackgroundTaskRegistry` 的 `wake: id => this.runs.service.wake(id)`（只对已在内存里的会话生效，对应 V1-04 第 4 节说的缺口）和 `openSession: id => sessions.getOpen(id) ?? sessions.resume(id)`（能把没打开的会话打开）。

## 3. 全局服务怎么拿主目录路径、怎么暴露给桌面主进程

### 3.1 拿主目录
- `packages/util/shared/src/home-layout.ts`：`HOME_LAYOUT`（第 19 行起）是主目录相对路径总表，`homePath(home, key, ...segments)` 组路径。现有键：`sessions`、`artifacts`、`harness`、`harnessRepo`、`harnessEvolution*`、`plugins`、`secrets` 等。**目前没有 `agents` / `spaces` 键**，新增时先在这里加（例如 `agents: "agents"`、`spaces: "spaces"`），再 `homePath(dataRoot, "spaces", spaceId, "board.jsonl")`；否则 `check:home-layout` 会拦手写路径。`secrets` 键已有（订阅来源密钥「新增一类键」就在 `secrets.json` 里）。
- 服务里的 `dataRoot`：Host 插件用 `serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession)` 取（见 harness-engineer 第 11 行），然后传给你的服务构造器。`boot.ts` 里 `options.dataRoot` 即这个根（`dataRoot: options.hostServices?.dataRoot ?? options.dataRoot`）。
- 范例构造：`packages/harness-evolution/harness-control/src/service.ts` 第 25 行 `new SelectionStore(homePath(options.dataRoot, "harnessState"), options.runtimeId)`。
- 同一个 `dataRoot` 注意 EV 等远端 Host：`packages/host/agent-host` 的配置自带 `dataRoot`，所以放在 `dataRoot` 下的存储天然可以服务器/桌面通用。

### 3.2 暴露给桌面主进程（之后要加 IPC 时）
- 把服务在 Host 里 `provide`（如 `harness.evolution`），桌面端经 `apps/desktop/src/main/runtime-v2/runtime-registry.ts` 的 `profileService(profile, "<服务id>")` 取（第 534 行 `harnessEvolution()` 是范例），并提供订阅方法转发状态变化（第 539、558 行）。
- IPC 注册：`apps/desktop/src/main/harness-evolution/harness-evolution-ipc.ts`（范例）：`createIpcRegistrar`（`apps/desktop/src/main/ipc/registry.ts`，统一注册器，自带 trusted sender 和输入守卫），`ipc.handle(contract.<域>.<成员>, handler)`，事件用 `window.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.<xxx>Changed, change)`；`apps/desktop/src/main/index.ts` 第 284-285 行接线（`resolveXxx: async () => runtimeRegistry?.xxx()`，再 `subscribeXxx(ipc.notify)`）。
- 契约在 `packages/util/shared/src/desktop-bridge/contract.ts`（`desktopBridgeContract`）与 `packages/util/shared/src/runtime-v2/fixed-renderer.ts`（channel 常量表）；类型放 `@actspace/shared`；preload 按契约生成 bridge。`pnpm check:ipc-channels` 要求契约、main 注册、preload 三方一致，并禁止在注册器之外直接 `ipcMain.handle`。
- 远程/Web 客户端走 Host 协议（`packages/util/shared/src/host-protocol/`、`packages/client`），与桌面 IPC 是两条路，两边都要加才行（接口与界面清单另议）。

## 4. SelectionStore 摘要（packages/harness-evolution/harness-control/src/selection-store.ts）

接口（均为类内成员）：
- `new SelectionStore(root: string, runtimeId: string)`；`readonly records: SelectionRecord[]`（内存全量）。
- `open()`：建目录并 fsync 父目录；用 `SessionWriterLease.acquire({ sessionDir: root, sessionId: "harness-selections", runtimeId })` 拿独占写租约（失败抛 `STORE_LOCKED`）；读 `selections.jsonl`，逐行 `{ seq, record, checksum }`，校验 `seq` 连续（`seq === records.length+1`）和 `checksum = sha256(canonical({seq, record}))`；`schemaVersion===1` 的旧行就地迁移为 v2 并原子重写（临时文件 + rename）；尾部不完整行（没换行）转存 `recovery/partial-<uuid>.jsonl` 后截断；任何失败记为 `RECOVERY_BLOCKED`。
- `assertOwned()`：先看已有 `#failure`，再 `lease.assertOwned()`，丢租约记 `DURABILITY_BLOCKED`。
- `append(record)`：用 `#tail` Promise 串行；写入前 `assertOwned` + `#validate`；`open(..., "a", 0o600)` 写一行 JSON 后 `file.sync()`，再 fsync 目录，再 `assertOwned`，最后才 push 到内存；写失败置 `#failure`（之后全部拒绝）。
- `latest(id)`、`close()`（等 `#tail` 再释放租约）、`#validate`（schemaVersion、必填字段、时间戳、`revision === 上一条同 harnessId 的 revision + 1`）。
- 导出 `selectionHash(value)`（依赖 `canonical` from `@actspace/composition`）。

能不能抽成通用：**可以，但要拆开，不能原样复用。**
- 与业务耦合的只有 `SelectionRecord` 类型、`latest`、`#validate`、v1 -> v2 迁移、固定文件名 `selections.jsonl`、固定 `sessionId`、错误类 `HarnessControlError`。
- 通用部分：租约 + `{seq, record, checksum}` 行格式 + 逐条 fsync + 目录 fsync + 串行队列 + 尾行恢复 + 失败粘滞。
- 建议抽成 `AppendOnlyJsonl<T>`（参数：`root`、`fileName`、`leaseId`、`validate(record, history)`、`migrate?(row)`、`errorFactory`）。放哪里：它依赖 `SessionWriterLease`（`packages/session/session-persistence-jsonl/src/writer-lease.ts`）和 `canonical`（`packages/composition/composition`）；新建通用包要放 `packages/util/` 或 `packages/session/` 下，并注意不能让 `space*` 依赖 `harness-evolution/harness-control`（装配层，且 README 规定实现包只给装配层）。
- 抽取时的注意：(1) Space 的 `board.jsonl` 需要「每个 Space 一份」，所以一个进程会同时持有很多租约，需要在 close/归档时释放；(2) 每次写 fsync 两次对高频消息流水是热路径（`check:hot-path-reads`/scale-tests 会盯读；写入吞吐要另行评估，可对 `messages.jsonl` 提供「批量/延迟 fsync」选项）；(3) 全量读进内存 `records` 与 perf 规则冲突，看板/事件流水应改为只留索引或尾部窗口，按需读；(4) 租约默认是单 Host 独占，与 V1-01 的「运行时里的全局服务」一致，但跨机器（第二版）要重新考虑。
- 另有三个现成的参照：`packages/harness-evolution/harness-evaluation/src/results.ts`（也带 checksum）、`packages/host/agent-host/src/admin.ts`（租约/目录）、`packages/session/session-persistence-jsonl/src/storage.ts` + `repair.ts` + `jsonl-writer.ts`（会话日志本身，尾部修复与读取逻辑更完整）。

## 5. 建议的落地顺序（照抄清单）
1. `home-layout.ts` 加 `agents`/`spaces` 键（及其测试）。
2. 建库包 `roster`/`space`/`space-board`/`subscription`（服务类 + Host 端口 id/key），再建插件入口（manifest/plugin/lifecycle.test）；`tool-space` 与 `im-*` 同理。
3. `plugin-catalog.ts` 加行、`core/runtime/package.json` 加依赖、`boot.ts` 里需要晚绑定的服务照 `createBackgroundTaskHost` 做 Host 端口、`DEFAULT_HARNESS_SHARED_SERVICES` 加 tool-space 要用的 Host 服务 id。
4. `source-registry.mjs` 加 MANIFEST_PATHS/PACKAGE_PATHS。
5. 两个新目录 README + `packages/README.md` 能力目录表。
6. 生成与检查：`node scripts/generate-desktop-build-graph.mjs`；`pnpm --filter @actspace/runtime build && pnpm generate:plugin-loader && pnpm gen:contract-matrix`；`pnpm check:packages`、`check:docs`、`check:package-cutover --strict`、`check:home-layout`、`check:service-access`、`check:hot-path-reads`、`check:scale-tests`、`test:scripts`。
7. 不确定处：`harness.evolution` 这类插件自提供的服务 id 未登记在 `service-contract.ts` 的总表里（只在 manifest `contributions.services` 与自己的类型里）；新服务按这种方式即可，但若要给别的包经 `serviceView` 取用，需要在 `service-views.ts` 补对照行。本次没有逐一核对 `generate-shared-modules` 对新 Host 端口的要求，实施时以 `pnpm check:packages` 输出为准。
