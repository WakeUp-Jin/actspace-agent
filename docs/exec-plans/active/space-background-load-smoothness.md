# 后台命令很重时界面保持流畅

## 目标

Space 成员同时跑测试、构建这类重命令时，ActSpace 的输入、滚动、切换成员标签仍然跟手；成员的重命令不会把整机内存挤满。成员跑什么命令、怎么跑不受干预。

## 范围

- 包含：成员命令的启动优先级、bash 工具的两句引导、侧栏会话列表的刷新频率、Space 对话视图的挂载范围和切换、重命令按负载排队、资源面板的卡顿记录。
- 不包含：改写或拦截成员的命令；通过环境变量限制测试工具的并行度（用户 2026-12-25 明确不要）；限制 Space 的成员数。

## 背景

- 相关文档：[性能与内存约定](../../coding-standards/perf-memory-conventions.md)、[性能待办](../perf-backlog.md)、[资源监控规范](../../design-docs/frontend/front-资源监控规范.md)、[新功能开发清单](../../design-docs/frontend/front-新功能开发清单.md)。
- 现象（2026-12-25，10 核 16 GB 的 macOS）：3 到 4 个成员工作时，成员的 node 子进程合计约 409% CPU、2.33 GB，界面开始卡。同时段安装版日志里有 9 次「Too many pending requests」。
- 已量到的（开发版、模拟成员、外部压满 CPU）：打字和滚动基本不变；切换成员标签 p95 从约 70 毫秒升到约 200 毫秒；成员工作时对话区 3654 个节点，结束后 1145 个；整机每分钟换出约 1.4 GB，出现过一次约 700 毫秒的卡帧。
- 相关代码路径：
  - 启动命令：`packages/sandbox/sandbox/src/node-ports.ts` 的 `spawnHostProcess`（bash、PowerShell 都经它），`packages/external-engine/engine-driver/src/process.ts` 的 `WireProcess`（Codex、Claude Code 成员）。
  - bash 工具：`packages/shell/tool-shell/src/`。
  - 侧栏刷新：Host 的 `packages/host/agent-host/src/bootstrap.ts`（每条会话事件发一次 `sessions-changed`），渲染端 `apps/desktop/src/renderer/App.tsx`（收到就整表重读，没有间隔）。
  - Space 对话：`apps/desktop/src/renderer/components/space/session/`、`components/messages/ToolActivityGroup.tsx`、`components/conversation/use-mounted-turns.ts`。
  - 资源面板：`apps/desktop/src/main/resource-monitor/`、`apps/desktop/src/renderer/components/settings/resources/`。
- 已知约束：macOS 没有按进程组限制 CPU 或内存的机制，能用的只有调度优先级和「晚一点启动」。开发机是 Linux，macOS 上的效果要用户在真机上确认。

## 风险

- 降优先级后成员的命令在机器被占满时变慢。缓解：只降一档（nice 10），空闲时不受影响；不用 macOS 的后台档（会被限到能效核、限磁盘）。
- 排队让成员的重命令晚启动。缓解：有最长等待时间，到点照常启动；轻命令不排队；排队原因写进工具结果。
- 只挂末尾一段后，按元素找对话内容的代码（点信件跳到派活行）可能找不到目标。缓解：跳转前先把目标挂上，补对应测试。

## 工作包

一个执行者按顺序做，每个包一个 PR，后一个 PR 叠在前一个上。

| 包 | 做什么 | 能改的目录 | 依赖 | 写法 | 验证命令 |
|---|---|---|---|---|---|
| A 后台让路 | 成员命令和外部引擎进程降一档优先级启动；`blockMs` 加说明，转后台后的提示不再鼓励叠命令；渲染端侧栏刷新合并、加最小间隔 | `packages/util/shared`、`packages/sandbox/sandbox`、`packages/shell/tool-shell`、`packages/shell/tool-pwsh`、`packages/external-engine/engine-driver`、`apps/desktop/src/renderer`（只限侧栏刷新） | 无 | 分工 | 各包的 `pnpm --filter <包> test`，`pnpm check:hot-path-reads` |
| B Space 对话视图 | 运行中的过程只挂最近几行；流式时输入区不跟着每帧重渲染（切标签不重读、只挂末尾一段没做，见决策记录） | `apps/desktop/src/renderer/components/space`、`components/messages`、`components/conversation` | A | 分工 | `pnpm --filter @actspace/desktop test`，前端验收按 `docs/FRONTEND_VERIFICATION.md` |
| C 按负载排队 | 重命令启动前看机器放不放得下，放不下就排队；重命令按同类命令上次的实测开销认定；停成员、归档 Space 时清掉后台命令 | `packages/shell/tool-shell`、`packages/space` | A | 分工 | 各包测试，`pnpm check:scale-tests` |
| D 卡顿记录 | 资源面板记下界面的长任务和 Host 的事件循环延迟，「复制快照」带上 | `apps/desktop/src/main/resource-monitor`、`apps/desktop/src/renderer/components/settings/resources`、`packages/util/shared` | 无 | 分工 | 桌面端测试 |

## 验证方式

- 命令：每个包改动范围内的测试，提 PR 前跑 `pnpm lint`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:perf-guards`、`pnpm check:docs`。
- 计数守卫：A 的侧栏刷新（一阵事件只读一次列表）、B 的挂载数量（不随对话长度和工具调用数增长）各留一条守卫并登记到 `scripts/perf-guards.json`。
- 实机：用户在 macOS 上装上后，让几个成员同时跑测试，卡的时候点资源面板的「复制快照」。

## 进度记录

- [x] 2026-12-25：方案和三个选择经用户确认。
- [x] 2026-12-25：A 后台让路。macOS 上的效果没有量过，等用户真机确认。
- [x] 2026-12-25：B Space 对话视图（运行中的过程行限量、输入区不随帧重渲染）。
- [x] 2026-12-25：C 按负载排队，停成员和归档时清后台命令。macOS 上 `vm_stat` 读数和排队的实际效果没有量过。
- [ ] D 卡顿记录。

## 决策记录

- 2026-12-25：bash 的限制选「按负载排队」，不做固定串行。机器有余量时不耽误并行，没余量时自动变成串行。
- 2026-12-25：不加并行度提示。用户要求成员怎么跑命令完全不干预。
- 2026-12-25：降优先级用 `os.setPriority`，不用 macOS 的 `taskpolicy`。三个平台一套写法，子进程继承；在 4 核 Linux 上开 8 个满载进程，前台一段固定计算从 59 毫秒变成 131 毫秒，后台降到 nice 10 后回到 59 毫秒。
- 2026-12-25：侧栏刷新只在渲染端合并（每秒最多读一轮），Host 照旧每条事件发一次 `sessions-changed`。通知本身很小，贵的是整表重读；Web 端已经在自己那侧合并，Host 端再合并会让两个客户端的延迟叠加。
- 2026-12-25：卡顿记录从 A 拆成独立的 D。它和让路的三项改动互不依赖，单独一个 PR 好审。
- 2026-12-25：B 只做了两项。成员工作时对话区节点数是结束后的三倍，多出来的都是运行中那一轮平铺的过程行，所以先限量；输入区每帧重渲染是数出来的（30 帧 30 次）。另外两项没做：
  - 切标签不重读：现在每次切标签都会向 Host 整份重读一次会话（`SessionProjectionScope` → `bridge.watch`），读回来即使没有新内容也会换掉 cell、触发一次整段重渲染。要省掉它得改 `@actspace/client` 的 `applyEnvelope`（同一版本的读回结果不换引用），Web 端也走这段，没有真机数据支撑前不动。
  - 只挂末尾一段：Host 一页只给 20 轮，成员会话一次派活是一轮，实际攒不到很多轮。仍记在[性能待办](../perf-backlog.md) L4。
- 2026-12-25：C 的几条规则是边量边定的。
  - 「放得下」按上一次的峰值算，不是「还剩 1 个核就放」。在 4 核机器上试过后一种：一条用 3 个核的命令在跑，第二条马上被放行，6 个满载进程挤 4 个核。现在的结果是 3 核的命令一条一条跑，1 核的四条一起跑。
  - 「有重命令正在干活」不能直接看量到的数够不够重：刚启动的命令第一次量出来接近 0，几条互相抢核时每条也不到 2 个核，两种情况都会把下一条放进来。所以刚启动 30 秒内算在干活，之后用着 1 个核以上算在干活。
  - 没有别的重命令在干活时直接启动、不看机器负载。用户自己开的程序把机器占满时，不能让 Agent 的每条重命令都等满 120 秒；macOS 的可用内存读数这次也没法在真机上核对，这条规则让读数偏小时最多退化成串行。
  - 排队的提示只写进工具结果给模型看，界面上排队中的命令和正在跑的命令看起来一样。渲染端现在没有读 `tool-progress` 的地方，要显示得另做。
  - 停成员用 `stopByUser`，成员下一步会看到「用户停了这个后台任务」。只停某一次调用（带 `callId`）时不动后台命令。

## 执行模式

交互模式。用户确认方案后由云端 Agent 连续执行，不派子智能体。
