## [2026-12-02 08:00] | Task: Harness 自我改进第二版（被动自进化 + 自进化页）

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话编排（夜间无人值守）。P1、P3、P4 由 Codex 经 hc 执行（codex exec，high/xhigh）。P0、P2、P5、P6 和验收后的修复由 Opus 子智能体完成。P4d、全量验证和 P7 验收由 Sonnet 子智能体完成。P7 的真实评估交给 P4 的 Codex 会话`
- **Base Model**: `claude-opus-5-5（主会话、P0/P2/P5/P6、修复）、claude-sonnet-5-5（P4d、验证、验收）、Codex GPT-6.1（P1/P3/P4、真实评估）`
- **Runtime**: `Claude Code CLI，macOS（Apple Silicon）。验收用真实 Electron 开发版 + CDP 和真实模型（deepseek-flash），真实评估用 Harbor 0.20.0 + Docker 29.3.1`

### 📥 User Query

> 按 V2-01、V2-02、V2-03 的设计和执行计划做 Harness 自我改进第二版。批 0 到批 3 全部执行到 P7 验收，用户第二天早上看结果。

### 🛠 Changes Overview

**Scope:** `@actspace/stats-read-model`（新）、`@actspace/harness-evaluation`（新）、`@actspace/harness-engineer`（新）、`@actspace/harness-repo`、`@actspace/plugin-manager`、`@actspace/boot`、`@actspace/runtime`、`@actspace/agent-service`、`@actspace/session-journal`、`@actspace/session-transcript`、`@actspace/session-storage`、`@actspace/agent-host`、`@actspace/cordis-adapter`、`@actspace/client`、`@actspace/shared`、`@actspace/sandbox`、`apps/cli`、`apps/desktop`、`apps/web`、发布脚本、设计文档和包 README

**Key Actions:**

- **批 0（P4d、P0）**：删掉旧的 nono 评估路径和沙箱的 evaluation 用途。搭好共用契约：评估结果、`harness.evolution` 的 14 个方法、自进化设置、被动修改的状态（评估中、待审核、排队、过期、生效失败）、会话头 `harnessEngineer` 标记、`HOME_LAYOUT` 新目录。建好三个新包的骨架，接好桌面 IPC 的 14 个通道。
- **P1 统计读取服务**：桌面端的统计实现搬进 `packages/stats/stats-read-model`，成为 Host 服务。新增会话级工具 `harness_stats`，它和统计页读的是同一份数字。工程师会话单独归一类，统计页和列表默认不计入。搬家前后用同一份数据对比，数字一致。
- **P2 被动修改流程**：`plugin_edit_submit` 加了必填的 `reason` 和 `evidence`。Harness 工程师会话里提交的修改自动算被动修改，提交后自动评估，评估结束进入待审核。评估「变差」会退回编辑中，并在工程师会话里通知它、把它唤醒。批准时每次都重新同步、检查、构建，冲突记过期，构建失败记生效失败。审阅内容写进 `<name>.review.json`。`harness_inspect history` 不再只给 20 条。
- **P3 会话标记**：`createMainSession` 可以带 `harnessEngineer` 标记，标记写进会话头、摘要和列表项，会话列表默认过滤掉这类会话。transcript 包新增补生成全部 transcript 的 `backfill()`，以及写出会话清单的 `writeInventory()`。
- **P4 评估**：新增 Harbor 评估服务和 Python 适配器。评估在容器里用 Linux 命令行包，跑当前版本和候选两边，基线可以复用。
  - **产物重新定位**：命令行加了 `--foreign-artifacts`，产物进容器后用本 Host 的共享模块重新发布，完整性校验照旧。
  - **自动批准**：命令行加了 `--approve-all`，只能和 `--sandbox-inherited` 一起用，评估容器里的审批自动通过。
  - **鉴权方式**：模型连接加了鉴权方式，Bearer 连接也能评估。
  - **异常归类**：Agent 一侧的异常记 0 分。环境一侧的异常先重试一次：两边都失败就剔除这道题，只有一边失败记「未评估」。
  - **Apple Silicon**：arm64 的 Docker 按 Dockerfile 原生构建题目环境。有代理时，用临时的 `DOCKER_CONFIG` 给构建注入代理。
  - **随应用发布**：Linux 命令行包（arm64、x64）和适配器跟着应用一起发布。
- **P5 Harness 工程师**：
  - **调度**：默认每天 03:00 运行。错过的定时等下次空闲时只补跑一次。也可以手动运行或停止，同一时间只有一次运行。运行状态写进 `state.json`，运行到一半退出应用，下次启动记为失败，原因是「应用退出」。
  - **输入源**：三个输入源（历史会话、Harness 指标、改进历史）各写一份概览。
  - **提示词插件**：单独做成 `actspace.harness-engineer-prompt`，只加在带标记的会话里。
  - **服务**：`harness.evolution` 把各个方法转给修改流程和评估。
  - **评估通知**：评估结果通知（kind `evaluation`）在桌面端和 Web 都能显示。
  - **文档**：V1-03、V1-04、V1-05 和模板 AGENTS.md 同步了新写法。
- **P6 自进化页**：「扩展」下面新增「Harness 自进化」，照 demo 的 D1 版做。
  - **运行卡片**：显示运行状态、「立即运行」和「停止」。
  - **待审核列表**：每一条有依据、评估、改了什么三个标签页；可以批准、5 秒内撤销、填理由拒绝。
  - **其他部分**：处理中的修改、历史、运行设置（定时、评估位置、环境检查）。
  - **只读会话**：工程师会话以只读方式打开。
- **P7 验收**：
  - **自动检查**：全部通过。
  - **Electron 实机**：1–10 项在开发版上用 CDP 和真实模型（deepseek-flash）跑过，全部通过。统计页的数字和迁移前的截图一致，差异只来自验收期间新增的会话。验收前备份了 `~/.actspace-dev/harness`，做完后已恢复。验收期间新建的 6 个工程师会话留在 `~/.actspace-dev/sessions`。
  - **真实评估**：用最终的 Linux 命令行包在 Docker（aarch64）上跑 `terminal-bench-sample@2.0`，每题每边 2 次，覆盖提交 9d9759fe。
    - 首轮耗时 73 分 47 秒。两道 QEMU 题因构建依赖下载 404 被剔除，比较题数 N=8，当前和候选都是 13/16＝0.8125，结论「通过」。
    - 同样的输入再跑一次时复用了基线，只跑候选，耗时 36 分 49 秒，是首轮的 49.9%。
    - 模拟 Docker 不可用时，299 毫秒内返回「未评估」，原因是「需要可用的 docker」。
    - 跑完没有残留的容器、进程和临时配置。扫描 57,032 个文件，没有找到模型 key。
    - 有一次模型代理连接出错，单题重试后恢复。
- **验收后的修复**（提交 61782502）：
  - **HV2-01**：`harness_stats` 的结果里有 `undefined` 字段，会话日志只收纯 JSON，所以整轮失败。现在先转成纯 JSON 再写。运行失败时，原因只记在最后一条 `turn/end` 上，`lastRun.error` 改从那里取，运行卡片下面显示「原因：…」。
  - **HV2-02**：候选评估在容器里起不来，报「Harness state already holds another selection」。原因在写 `candidate.json` 的一侧：`artifactIds` 收了关掉或被跳过的 entry 的 artifact，挂载时却只有启用 entry 的，两边比对不上。现在只收启用 entry 的 artifact，和挂载的口径一致，`assertPinned` 的校验没有放松。报错也改成说明是 composition 不同还是 artifact 集合不同。新增的测试覆盖了修改、新增、停用三种候选。
  - **HV2-03**：「未评估」的原因原来拼的是原始 JSON，现在是一句中文，完整异常写进结果目录的 `<job>-error.json`。
  - **HV2-04/05/06**：已决定的行单行截断；详情的三个标签页改用 `SegmentedControl`；改评估位置后重新检查环境；处理中的修改不再重复报错；历史的来源显示会话标题。

### 🧠 Design Intent (Why)

第一版的自我改进全靠用户主动开口。第二版加上被动的那一半：Harness 工程师定时读历史会话和指标，自己提出修改，每个修改先在固定题目上评估，不比现在差才交给用户审核。用户在一个页面里看依据、评估结果和 diff，决定批准还是拒绝。

关键决定（取自计划决策记录）：

- **重新定位产物，不放宽安全模型。** 产物里写的是打包它的那个 Host 的绝对路径，并且计入完整性校验，所以不能直接搬进容器。容器里的命令行用自己的共享模块重新发布产物。缺模块时报清楚的错，评估记「未评估」。
- **区分谁出的错。** 候选把 Agent 弄崩应当记「变差」，不能记「未评估」。只有环境出问题才不评。否则真实使用中几乎每次都会是「未评估」，评估就没有意义了。
- **审批不放松。** `delete_file` 在完全访问下仍然要审批。评估容器是用完就扔的外层沙箱，只在这里用 `--approve-all` 自动批准。
- **只存一份逻辑。** 统计包不依赖 `@actspace/client`：插件副本不能导入它，模块级缓存也过不了身份检查。用量明细投影搬进统计包，token 和花费的换算放进 `@actspace/shared` 共用。
- **夜间编排。** P5 在单独的 worktree 里做，和批 1 的全量验证同时进行，做完再拣回主分支。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - Daytona 云端评估没有实跑，只验证了页面上的 key 提示和环境检查。
  - 完整的 Electron 发布安装包没有打包实跑：带着 Linux 命令行包的评估只在开发版和脚本里跑过。
  - Bearer 鉴权只用单测和真实 SDK 请求头测试过，没有用真实的 Bearer 服务凭据实跑。
  - 验收后的修复只过了单测和浏览器截图，没有在 Electron 里复验。HV2-02 的修复要「构建并更新」之后才生效。
  - P7 真实评估用的 `candidate.json` 是手工拼的，没有经过 `writeEvaluationVersions`，所以没覆盖到 HV2-02 修的那段。那段由 `evaluation-candidate.test.ts` 在 Host 内用 pinned 启动验证。
- **遗留**（已登记到 `docs/exec-plans/tech-debt-tracker.md` 的「Harness 自进化遗留」）：
  - 改进历史写来源时没有记会话标题，页面现在用会话列表反查。
  - 已经存在的 Harness 仓库里的 AGENTS.md 不会自动更新到新写法，模板只在新建仓库时写入。要不要给老仓库补，由用户决定。
  - 修复之前产生的「未评估」记录，原因仍是原始 JSON，重新评估即可。
  - 工程师会话的第一条任务文案、标题格式，以及「连续两次安静才算结束」的判断，都是 P5 自己定的，可以再调。
  - 计划目录 `docs/exec-plans/active/20261201-harness-self-improve-v2/` 按夜间模式的规矩先留着，等用户看过执行摘要再收尾。

### 📁 Files Modified

- `packages/stats/stats-read-model/**`（新包，统计实现从 `apps/desktop/src/main` 迁入）
- `packages/harness-evolution/harness-evaluation/**`（新包）
- `packages/harness-evolution/harness-engineer/**`（新包）
- `packages/harness-evolution/harness-repo/src/{contracts,edits,merge,evolution-history,evolution-settings}.ts`、`templates/agents-md.ts`
- `packages/harness-evolution/plugin-manager/src/{edits,passive,restart,tools}.ts`
- `packages/core/runtime/src/harness/{plugin-edits-host,agent-runtime-plugin}.ts`、`startup/{launch,profile-services,service-views}.ts`、`plugin-catalog.ts`
- `packages/core/agent-service/src/application.ts`、`packages/session/session-transcript/src/history.ts`
- `packages/util/shared/src/{harness-evaluation,harness-evolution,harness-evolution-settings,usage-statistics,usage-cost,session-list}.ts`
- `packages/composition/cordis-adapter/src/plugin-artifact.ts`、`packages/host/agent-host/src/node-ports/*`
- `apps/cli/src/{args,types}.ts`、`runtime-v2/{approval,host-adapter,host,run}.ts`
- `apps/desktop/src/main/{index.ts,harness-evolution/*,runtime-v2/*}`、`apps/desktop/src/renderer/components/harness-evolution/*`
- `scripts/package-agent-cli.mjs`、`scripts/package-evaluation-resources.mjs`、`scripts/release-package.sh`、`.github/workflows/release.yml`
- `docs/design-docs/自进化的方案设计/*`
