# R2：多装一套 harness 的启动时间与内存

结论先行：**很便宜。** 同一份内置配置再装一套，实测约 **0.22 秒、堆 +1.1 MB、RSS +1~2 MB**（有噪声）。装 5 套堆总共约 +5 MB。代码和已加载的模块是共享的，每套只多一份插件实例。设计稿 V1-02 第 10 节「没有实测数据」这条可以划掉。

## 1. 一套 harness 怎么被加载

链路（`packages/` 下）：

1. `prepareDefaultHarnessArtifact`（`core/runtime/src/harness/default-harness.ts:120`）把内置插件发布成 artifact，返回 `HarnessMountRequest`。内置 38 个启用条目，19 个 artifact（1 个 kernel + 18 个工具插件）。artifact 目录以内容哈希命名，所以同内容的 artifact 在磁盘上只有一份。
2. `HarnessGenerations.prepare(harnessId, rev, request)`（`composition/boot/src/harness-generations.ts:55`）调用 `mountHarness`。
3. `mountHarness`（`composition/boot/src/harness-mount.ts:102`）先 `prepareMount`（`:44`）：对每个 artifact 做 `verifyPluginArtifact`（`:54`，读盘、遍历文件、算哈希，每次 mount 都重做）、发现 codec、`importArtifactModule`（`:94`，即 `cordis-adapter/src/plugin-artifact.ts:191` 的 `import(file://…)`）。
4. 然后 `mountIsolatedCordisTree`（`cordis-adapter/src/cordis-tree.ts:62`）在 Host 的 Cordis 根下挂一棵独立的 EntryTree（`:150-152`），条目的 `provides` 用 isolate 隔开，靠 `sharedServices` 白名单（`DEFAULT_HARNESS_SHARED_SERVICES`，`default-harness.ts:38`，约 25 个）看到 Host 的服务。
5. 每次跑任务 `acquire` 租约：只是在这套 mount 的 scope 下再开一个子 scope（`harness-generations.ts:114-135`），不重新实例化插件。
6. 对外入口是 `HarnessControl`（`harness-evolution/harness-control/src/service.ts`）。它只在 `#launchMain`（`:73-115`）里 `prepare("main", …)` 一次，id 写死；`inspect`、`users`、`running`、`replaceInPlace` 都默认 `"main"`（`harness-generations.ts:138-139`、`service.ts:137,168`）。底层 `HarnessGenerations` 本来就按 id 管多套，测试里 `"a"`/`"b"` 并存（`composition/boot/tests/harness-generations.spec.ts:44-50`）。

**每套一份：** 插件实例（38 个条目的 `apply` 结果：工具注册表、上下文服务、LLM 服务实例、approval、sandbox 适配、context-files 索引等）、一个 `AgentScope`、一棵 EntryTree、`Generation` 记录、统计 observer（若配置）。

**全局共享：**
- Host 服务（`sharedServices` 里那些）只有一份。
- ESM 模块缓存：同一个 artifact 路径只 import 一次，模块级变量在各套之间是共享的。测试明确写了这一点（`harness-generations.spec.ts:44` 「module globals are shared even across isolated instances of the same artifact」，同一 artifact 装两个 id，模块内计数器 1、2 累加）。含义：好处是代码只占一份；风险是插件里写模块级单例缓存时，不同 Agent 会串。
- 内置 harness 构建产物很小：kernel 780 KB + 工具插件 428 KB，共 1.2 MB 源码（`dist/default-harness`）。

**Agent 自己的包（`bundles/` 里的代码）：** artifact 内容不同就是新的文件 URL，要重新 import。Node 的 ESM 模块**不能卸载**，进程内一直占着。所以「卸掉一套 harness」释放的是插件实例，不是代码。每次进化出新版本的包，旧版本的模块也留在进程里直到退出。这是读代码推断，没测。

## 2. 实测

方法：把仓库复制到 `/Users/wakeup-jin/.claude/jobs/7c6edc98/tmp/research/repo`（没动原仓库），`pnpm install` + `pnpm --filter @actspace/runtime... build`，在副本里写了一个 vitest（`packages/core/runtime/src/harness/zz-cost.test.ts`，沿用 `default-harness.test.ts` 的 Host 装配，真实内置 harness）。堆数字在 `gc()` 之后取 `heapUsed`。第二套及以后用独立的 `new HarnessGenerations(root.context)` 对同一份 `request` 做 `prepare("agent-N")`。跑了两次，结果一致。

环境：Node 22.23、Apple Silicon macOS，Host 是测试用的桩（LLM、会话是假的，其余服务真的）。

| 项目 | 数字 |
| --- | --- |
| 冷启动：`runtime.initialize`（首次 import 全部模块 + 挂第一套 main） | 约 0.81 s |
| `builtin()`（发布 19 个 artifact + 校验） | 约 0.26 s |
| `verifyPluginArtifact` × 19（只做校验） | 约 0.10 s |
| 单套 `mountHarness`（含校验，模块已缓存） | 约 0.21 s；其中校验约 0.10 s，条目激活约 0.11 s |
| 单套 `dispose` | 约 0.08 s |
| `prepare("agent-1..5")`，每套 | 0.217–0.236 s；堆 +1.0~1.2 MB（第一次读数 −0.4~+1.0，是 gc 噪声）；RSS +1~2 MB（偶尔一次 +6.8，噪声） |
| `acquire` / `release` 5 套 | 0.3 ms / 0 ms |
| 5 套一起 `close` | 约 0.42 s；堆回落约 3.3~3.5 MB（不是全部，另有残留 +0.7~1.9 MB，包括模块缓存） |

基线：堆约 90 MB、RSS 约 210–227 MB（整个测试进程）。

局限：
1. Host 是桩；真实应用里 Host 服务更重，但它们只有一份，不随 Agent 数增加。
2. 测试里没有自定义包，没有 `context/` 文本。真有大量上下文文本、Skill 时，每套的 context-files 索引会更大（预计与文本体积成正比，没测）。
3. 没测不同 artifact（每个 Agent 各自的包）的首次 import 成本：按冷启动 0.8 s 里 import 占的部分估计，一个几十 KB 的工具插件包是几毫秒到几十毫秒。
4. 没有真实跑 LLM 的任务，所以没测一次运行里 agent-factory 创建循环的开销（这部分按会话算，不按 harness 套数算）。

## 3. 闲置卸载 / 代际回收：现有什么，能不能复用

已有：
- 代际状态机 `ready → current → retired → disposed`，`#collect`（`harness-generations.ts:183-190`）在 `retired` 且 `users === 0` 时自动 `mount.dispose()` 并从记录里删除。释放租约时也会触发 `#collect`（`:131`）。这套回收逻辑是现成的。
- `onIdle(harnessId)` 回调（`:53`、`:130`）：某一套 users 降到 0 时触发。`HarnessControl` 现在只在 `id === "main"` 时用它去排「空闲后应用编辑」（`service.ts:24,185-195`）。放开这个过滤、按 id 起一个空闲计时器，就是现成的钩子。
- `close()`（`:162`）把全部 current/ready 置为 retired 再回收，等持有者归还。
- 会话层有类似的空闲回收可做参考：`maxIdleSessions` LRU，默认 3（`core/runtime/src/session/session-controller.ts:553`），配合 `addPin` / `addReleaseGate`（`agent-runtime-plugin.ts:`「Idle Session release」一段）。

缺口：
- **没有把一套 current 变成 retired 的方法。** `discard` 对 current 直接抛错（`:152`），当前只有 `close()` 能退役 current。需要加一个 `unload(harnessId)`：users 为 0 时把 record 置 retired、从 `#current` 里删掉、走 `#collect`。几行代码。
- **没有「按 id 装一套」的对外方法。** `HarnessControl` 只在启动时装 main（与设计稿一致）。
- `HarnessControl.acquire`（`service.ts:209`）所有 id 共用一把 `#exclusive` 串行闸门。按需装一套新的约 0.22 s，如果放进这把闸门里，期间别的 Agent 的 `acquire` 也会排队 0.22 s。要么装的时候不占闸门，要么接受这点延迟。
- 选择记录（`selection-store.ts`）已按 harnessId 分开，卸载后再装回，要用同一个 revision 恢复（`restore`）。

## 4. 对 V1 设计的建议（只就成本回答，不改设计）

1. 成本支持「第一次要用时装，闲置后卸」的做法，但不必为省内存而卸：5 个 Agent 同时在线堆只多约 5 MB。主要开销是时间，每次约 0.22 s；约一半是重复的文件校验（19 个 artifact 每次都重新读盘算哈希），如果以后要压缩，可以对同一 artifactId 缓存校验结果，装第二套就降到约 0.11 s。这是以后的事，现在不必做。
2. 同时装载上限：按实测，设 8~10 套没有压力；真正的约束是第 3 条「各套共享的模块缓存」和 Agent 自己代码包的模块不可卸载。
3. 空闲卸载的默认值取几分钟即可（重装 0.22 s，用户基本感觉不到）。建议先不做 LRU 上限，只做空闲计时。
4. V3 文本服务（`context-files` / `context/`）每套各有一份，这点读代码确认：它是 harness 条目 `context-files`（`plugin-catalog.ts:129`）。等 V3 的 `context/` 实际合进来后，应该测一次大文本量下的单套内存。
