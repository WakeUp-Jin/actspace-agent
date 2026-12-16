# Harness 自我改进第四版

**状态：执行中（2026-12-16 开始），编排模式。**

## 目标

Harness 工程师在插件仓库里自己开分支、提交、申请上线，用户批准才合并进 `main`。找问题的输入减到三种。评估按 Agent 出题，用 Agent 自己的模型，云端用 Modal。

## 范围

[V4-02](../../../design-docs/自进化的方案设计/V4-02-自我改进-修改检查与上线.md) 第 2–8 节，[V4-03](../../../design-docs/自进化的方案设计/V4-03-自我改进-发现问题.md) 第 9 节五项，[评估 V2](../../../design-docs/自进化的方案设计/评估-V2-框架.md) 第 9 节五项，含自进化页和统计页的跟随改动。

## 不做什么

不做评估 V3（`docs/todo.md`）。不改判定规则、回放、三种生效时机和失败回退。不做出题功能。不动压缩的做法。不改 `apps/web`。不兼容旧的修改记录。不删任何用户数据。

## 约束

- 旧修改记录移开，不删。验收只用 `~/.actspace-dev/`，先备份。
- 留在 `codex/optimize-harness-evolution`，原地做。用户要求才提交、推送、提 PR；交 PR 前 `./scripts/ci.sh` 通过。
- 六个包做完才验收、提 PR。
- 执行者只改自己写入范围里的文件，不提交，不改本文件和实现约定。
- `pnpm install`、`pnpm build`、`pnpm test`、`./scripts/ci.sh` 和生成文件只由主会话在批与批之间跑。只有 B 能加依赖、动锁文件。执行者的 `pnpm` 命令都包在 `tmp/build-lock.sh` 里跑，报告写到 `tmp/reports/v4-<包>.md`。

## 必读文档

都读：`AGENTS.md`、[编排指南](../../../ORCHESTRATION_GUIDE.md)、三份设计、[实现约定](contract.md)。A、B 另读 `packages/harness-evolution/README.md`、[沙箱设计](../../../design-docs/execution-safety/agent-沙箱设计.md)、[权限模型](../../../design-docs/execution-safety/agent-tool-permission-model.md)。C 另读 [11](../../../design-docs/自进化的方案设计/11-Harness统计设计.md) 第 6 节。

## 工作包表

| 包和执行者 | 做什么 | 写入范围 | 写法 |
|---|---|---|---|
| A 流程 · Codex | 约定 1、3（函数和闸门）、4–8、10（查文字）| `packages/harness-evolution/` 的 `plugin-manager`、`harness-control`、`harness-repo`（B 的三处除外）；`packages/core/runtime/src/harness/`；`packages/composition/boot`；`packages/subagent/subagent/src/preset.ts`；`packages/util/shared/src/` 的 `harness-evolution.ts`、`desktop-bridge/contract.ts`、`home-layout.ts`；`packages/host/agent-host` 里 `harnessEvolution` 的转发；文档 V4-02、V1-03、V1-04 | 分工 |
| B 仓库和权限 · Codex | 约定 2、3（命令、启动器、脚本）、11 | `harness-repo/src/` 的 `templates/`、`repo.ts`、`git.ts` 和它们的测试；`apps/cli`；`packages/shell/tool-shell`；`packages/core/tool-runtime`；`packages/sandbox/sandbox`；`apps/desktop/src/main/service.ts`；`scripts/` 里打包用的脚本；`packages/skill/official-skills/skills/actspace-docs/` 手写的部分；文档 `execution-safety/` 三份、V1-02；锁文件 | 分工 |
| C 发现问题 · Codex | 约定 10 | `packages/harness-evolution/harness-engineer`；`packages/stats/stats-read-model`；`shared/src/harness-stats.ts`；文档 11 第 6 节、V4-03 | 分工 |
| D 评估 · Codex | 约定 9 | `packages/harness-evolution/harness-evaluation`；`shared/src/` 的 `harness-evaluation.ts`、`harness-evolution-settings.ts`；文档 V2-02、评估 V2 | 分工 |
| E 桌面端 · Sonnet | [步骤计划](e-frontend.md) | 见该文件 | 步骤 |
| F 整体验收 · Codex | [步骤计划](f-acceptance.md) | 只写 `tmp/` | 步骤 |

后端四个包要读代码做判断，写成分工；E、F 照清单做，写成步骤。

## 批次和并行

Codex 用 `gpt-6.3-astra`，执行者 effort high，用 `hc run --bg` 启动。主会话只协调。

| 批 | 内容 | 为什么 |
|---|---|---|
| 0 | A 把检查抽成导出函数（约定 3） | B 的命令要调它 |
| 1 | A 主体（最前面先改页面接口，约定 8；接上 B 的登记接口和 D 的 `agentId`）、B、C 第一段（删规则、去掉 `contextSource`）和提示词、D，并行 | 四块目录不重叠 |
| 2 | A 交回页面接口后并行：C 第二段其余部分（改进历史、查文字、跟上页面接口），E | 都要用 A 的接口 |
| 3 | 独立审查（Codex xhigh 看 A、B，Codex high 看 C、D）→ 修 → F → 修 → 收尾 | 权限的改动要由没参与实现的人看 |

- 批 1 结束时桌面端类型检查不过是预期内的，E 修平。
- 检查点：批 1、批 2 之后，主会话通读写给模型的三份文字（仓库的 `AGENTS.md` 和仓库规矩，`actspace-docs` 的 `workflow.md`，工程师提示词），原文给用户看过再往下走。

## 覆盖表

| 要改的地方 | 包 |
|---|---|
| V4-02 §2 git 由 Agent 做 | A 底座不再做，B 权限 |
| V4-02 §3 工作过程 | B 仓库规矩和 Skill，C 提示词 |
| V4-02 §5 仓库里放什么 | B |
| V4-02 §6 检查 | A 函数和闸门，B 命令和脚本 |
| V4-02 §7、§8 评估在分支上做，批准、试合、拒绝、放弃、历史 | A，E 页面 |
| V4-03 §9 第 1 项 删规则 | C，E |
| V4-03 §9 第 2、4 项 输入、提示词 | C |
| V4-03 §9 第 3 项 改进历史 | A 给 `ref`，C 清单 |
| V4-03 §9 第 5 项 查文字 | A 函数，C 接上 |
| 评估 V2 §9 第 1、2 项 题、模型 | D，A 传 `agentId` |
| 评估 V2 §9 第 3 项 Modal | D，E 文字 |
| 评估 V2 §9 第 4、5 项 公开题、真跑 | F |

## 验证

主会话在每批前跑好 `pnpm --filter @actspace/runtime build`。每条预期都要有断言。E、F 的验证在各自文件里。

| 包 | 命令 | 预期 |
|---|---|---|
| A | `pnpm --filter @actspace/harness-repo --filter @actspace/plugin-manager --filter @actspace/harness-control --filter @actspace/boot --filter @actspace/runtime --filter @actspace/subagent test` | 申请上线时底座不提交、不同步；有未提交改动被退回。上线后 `main` 多一条合并提交，工程师的提交都在。`main` 前进后冲突的改动变 `needs-update` 并发了消息，不相干的不变。`main` 被别人动过时申请和批准被挡住。拒绝、放弃后 `refs/archive/` 里有收尾提交和理由。版本 1 的记录被移开。没装起来的 Agent 查得到文字 |
| B | `pnpm --filter @actspace/harness-repo --filter @actspace/agent-cli --filter @actspace/tool-shell --filter @actspace/tool-runtime --filter @actspace/sandbox --filter @actspace/official-skills test` | 新仓库有导航版 `AGENTS.md`、仓库规矩、计划模板、`scripts/check.sh` 和 git 设置；旧仓库只补一次。`check` 对好的 worktree 退出 0，对导入不存在模块的退出 1 并报文件和行，不拿写入锁，数据目录里没有新文件。`bash` 能在登记过的 worktree 和仓库目录里跑，别的会话的 worktree 被拒。沙箱里 `.git/hooks`、`.git/config` 写不进去。没有 `ACTSPACE_PLUGIN_CHECK` 时脚本退出 2 |
| C | `pnpm --filter @actspace/shared --filter @actspace/stats-read-model --filter @actspace/harness-engineer test` | 规则剩 7 条，三个数字还在。工程师的输入只有三份。改进历史每行带 `ref`。提示词测试钉住四条分析规则和「先读仓库的 `AGENTS.md`」 |
| D | `pnpm --filter @actspace/shared --filter @actspace/harness-evaluation test` | 带 `agentId` 时数据集是公开题加这个 Agent 的题，别的 Agent 的题不带。用 Agent 自己的模型，没设时用默认的。云端的任务配置是 `modal`，不查 Docker，缺登录信息时 `modal-token` 不过。日志里没有 Modal 的 token |

批 3 前主会话跑 `pnpm build && ./scripts/ci.sh`、`pnpm check:docs`、`pnpm check:packages`，都通过。

## 风险和回退

- **权限。** 审查发现有堵不上的出口，就停下问用户。B 的权限改动单独一个提交。
- **试合要 git 2.38 以上。** 版本不够时报清楚。
- **Modal 没真跑过。** D 用假的 Harbor 测，真跑在 F 第 5 组。注册或付款不通时停在那里，由用户决定是否改回 Daytona，改回时由执行者正向改。
- **B 改模板会碰到 A 的测试里钉住的文字。** 谁的测试谁改，交回里写明。

## 进度记录

- 2026-12-16 立项。六份调查做完（现有流程、仓库和权限、发现问题、评估、桌面端、检查命令能不能做），本机 Harbor 0.20.0 确认有 Modal 环境。
- 2026-12-16 用户确认，开始执行。批 0 和批 1 里不依赖批 0 的部分一起派出：A 批 0、B 前三步、C 第一段、D。
- 2026-12-16 基线 `acb4f695`。四个 Codex 用带沙箱的 `--approve-for-me` 启动（关沙箱的参数被主会话的权限系统拦下）。主会话核实公开题 `terminal-bench-sample@2.0` 能下载（10 道），见 `tmp/reports/v4-dataset-check.md`；设了 SOCKS 的 `all_proxy` 时 Harbor 会报缺 `socksio`。

- 2026-12-16 A 批 0、B 前四步、C 第一段、D 交回。主会话在沙箱外重跑 11 个包的测试，全过（含真实 Seatbelt），分包提交。接着派出 A 主体、B 的检查命令和启动器、C 的提示词。

- 2026-12-16 A 主体、B 的检查命令和启动器、C 第二段、E 交回。主会话跑全仓验证，查出：space 的一条测试直接往 `main` 提交被 main 看守挡住（测试改成草稿放独立分支，看守不变）；`plugin-manager` 对 harness-repo 的错误类用了 `instanceof`；`scripts/test/` 两份进程级测试没跟上新流程（48 条，另派一个 Codex 改测试）；B 的打包脚本让一条部署测试失败；评估包两处不合仓库检查的写法、契约矩阵过期、V4-02 里一处路径写法（主会话改）。Runtime 的 `agent-factory-plugin.test.ts` 超时和 V4 无关，是测试依赖本机装没装 Codex，已隔离。
- 2026-12-16 两个独立审查交回。A、B：必须修 5 条、应该修 8 条（`tmp/reports/v4-review-ab.md`）；C、D：必须修 3 条、应该修 4 条（`tmp/reports/v4-review-cd.md`）。全部认下并修，A、B 的十条由审查者用原复现脚本复查。

- 2026-12-16 审查的问题修完，A、B 的十条经审查者两次复查（`v4-review-ab-2.md`、`v4-review-ab-3.md`）。全仓验证（重新生成、`pnpm build`、全仓类型检查、`pnpm test`、`pnpm test:scripts`、契约矩阵、`check:packages`、`check:docs`、lint、`ci.sh`）全过，分包提交。第三次复查留下三条小的（等空闲的续做被重启接手时没采纳基线、续做再次失败时原会话没有通知、恢复说明一段没限定状态），提交后接着修。

- 2026-12-16 第三次复查的三条修完，审查者确认 3/3，第四次全仓验证全过，提交 `63b23cea`。派出 F 整体验收（`tmp/codex-briefs/20261216-v4-f-acceptance.md`）。验收前看到：本机没有 Modal 登录信息，第 5 组只能验到「缺什么写明」；用户的正式版开着，验收不动它。

- 2026-12-16 验收第 2 组真跑评估，每道题都挂在「候选扩大了 Host 的共享服务」。根因不是 V4 的代码：容器用的是仓库里 12 月 5 日打的 Linux 命令行包，里面 Host 的共享服务是 29 项，现在源码是 32 项。停掉两次评估，按当前源码重打这个包由验收者在容器里做。顺着查出第二条：容器里的 CLI 只从数据目录的设置取模型连接，不认适配器传的 `LLM_PROVIDER`/`LLM_API`/`ACTSPACE_EVAL_*`，挂上 Harness 后会卡在缺模型。两条都派了人修。

## 决策记录

- 2026-12-16 用户说「开始执行，全部做完」。草案里列的六项待确认按主会话的建议执行：包的分法和执行者；工具怎么变（新增 `plugin_edit_copy`）；放开 Agent 跑 git 的权限；底座的闸门自己查、不执行仓库里的脚本；`main` 的看守；每个包检查通过后主会话在当前分支本地提交，不推送。
- 2026-12-16 用户定：后端尽量交给 Codex `gpt-6.3-astra`，主会话只协调，桌面端用 Opus 或 Sonnet。桌面端没有新版面，用 Sonnet。
- 2026-12-16 分六个包，多于通常的 2–5 个：流程是最长的一块，仓库和权限按目录分出去才能并行。
- 2026-12-16 用户一侧的「放弃」去掉，改成在「需要更新」和失败的行上也能拒绝；拒绝理由仍然选填；一次改动的设计规范和执行计划上线后留在插件仓库里。
- 2026-12-16 用户定：放开主会话的 `hc` 命令；Codex 从这时起用完全访问启动，限制写在任务说明里。
- 2026-12-16 批次调整：B、D 先于 A 主体做完，所以 A 在主体里直接接上 B 的登记接口和 D 的 `agentId`，页面接口提到主体最前面；C 的提示词不依赖 A，提前开始。
- 2026-12-16 D 的云端改动和按 Agent 的改动交叠在 6 个文件里，拆开后中间那个提交编译不过，所以合成一个提交。要退回 Daytona 时由执行者正向改回，不靠 revert。
- 2026-12-16 写入范围补充：去掉 `abandon` 要同步删 `shared/src/` 的 `desktop-bridge/routes.ts`、`host-protocol/index.ts`、`runtime-v2/fixed-renderer.ts` 各一行，归 A。自进化页的服务实现和 Host 路由在 `harness-engineer`（`service.ts`、`host-methods.ts`），页面接口在那里的跟随改动归 C。
- 2026-12-16 检查命令遇到未提交的改动照常跑，只说一句事实（约定 3）。底座的闸门只认提交。
- 2026-12-16 写入范围再补充，都归 A：`shared/contract-tests/host-protocol.types.ts`，`shared/src/test/` 的 `desktop-bridge-contract.test.ts`、`service-boundary.test.ts`，自进化几个包共用的 `README.md`（工具数和工具表），`subagent/src/test/preset.test.ts`。桌面端的 `renderer/test/fixtures/space-c2-preview.tsx` 不在 E 的清单里，历史条目缺 `ref` 导致类型检查不过，主会话改了一行。
- 2026-12-16 检查失败项加一个选填的 `check` 字段（约定 3），说明是七项检查里的哪一项。原因：检查命令要告诉 Agent 是哪一类检查没过，光有文件和行号分不出来。A 实现，B 的命令直接透传。
- 2026-12-16 CLI 包新增两个生产依赖 `@actspace/harness-repo`、`@actspace/plugin-manager`（检查命令要调 `checkPluginEdit`），主会话跑了 `pnpm install`，锁文件随 B 的提交。
- 2026-12-16 批 1 后半和批 2 的提交按包分开，方便按块看。几个包的改动互相依赖（页面接口一变，工程师包和桌面端要一起跟），所以中间的提交单独编译不过，只有最后一个提交的状态跑过全仓验证。
- 2026-12-16 验收查出的两条按这样修：命令行包和当前 Harness 对不上时，评估第一次遇到就整次停，结论「未评估」并写明要重打 Linux 命令行包，不再一题一题重试（原先会把 40 次试验全跑一遍才落到未评估）；CLI 在容器里按环境变量在内存中接上模型连接，密钥不落盘，数据目录里已配置的同名连接优先。重打包由验收者按提交后的 HEAD 在 `node:22-bookworm-slim` 容器里做，只写 `artifacts/`，不动主仓库的依赖和源码，不占构建锁。
- 2026-12-16 审查后的几处决定：生效分步记录，动 `main` 之前先记下要做的事，全部成功才清理，中途失败后重试接着做（审查第 2、3 条）；批准较早申请的版本时，之后的提交和草稿存成查得到的快照再清理，不进改进历史（第 1 条）；申请和复查时分支改了别的 Agent 的目录就退回，失败类别 `agent-directory`（约定 3）；检查命令判断「改过哪些公共包」用合并基点，底座的闸门仍对比 `main`，为此 `checkPluginEdit` 和 `sharedPackageFailures` 各加选填的 `sharedDiffBase`（第 8 条）；用户会话发起的修改，拒绝理由和放弃原因也进改进历史（共享类型只加不改）；工程师提示词第 3 步加「写上来源会话和相关数字」。

## 收尾

F 通过后：写 history；V4-01、V4-02、V4-03、评估 V2 和 `自进化的方案设计/README.md` 的状态改成已实现；`docs/todo.md` 加用户要亲手看的几项；删本目录和 `exec-plans/README.md` 里的一行。
