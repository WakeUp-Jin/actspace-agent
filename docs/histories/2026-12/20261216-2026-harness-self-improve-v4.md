## [2026-12-16 20:26] | Task: Harness 自我改进第四版（Agent 自己管分支、发现问题减到三种输入、评估按 Agent 出题）

### Execution Context

- **Agent ID**: 主会话编排，不亲自写后端。A、B、C、D、F 由 Codex 经 `hc run --bg` 执行（effort high），E 由 Sonnet 子智能体执行。两轮独立审查由没参与实现的 Codex 完成（A、B 用 xhigh，C、D 用 high）。验收中查出的几处修复（`9b05ec5f`、`ada21df8`、`a0c49ec1`）也由对应包的 Codex 执行者修，主会话只做验证和提交。
- **Base Model**: 执行者 Codex `gpt-6.3-astra`，E 用 Claude Sonnet，主会话为 Claude（提交署名 Claude Fable 5.2、Claude Opus 5）
- **Runtime**: Claude Code CLI，macOS 本地工作区；评估用 Harbor 0.20.0 + 本机 Docker；`codex/optimize-harness-evolution` 分支，基线 `acb4f695`，16 个本地提交，未推送

### User Query

> 按 V4-02、V4-03、评估 V2 三份设计做 Harness 自我改进第四版：Harness 工程师在插件仓库里自己开分支、提交、申请上线，用户批准才合并进 main；找问题的输入减到三种；评估按 Agent 出题，用 Agent 自己的模型，云端改用 Modal。开始执行，六个包全部做完再验收。

### Changes Overview

**Scope:** `@actspace/plugin-manager`、`@actspace/harness-repo`、`@actspace/harness-control`、`@actspace/runtime`、`@actspace/boot`、`@actspace/harness-engineer`、`@actspace/harness-evaluation`、`@actspace/stats-read-model`、`@actspace/shared`、`@actspace/tool-shell`、`@actspace/tool-runtime`、`@actspace/sandbox`、`@actspace/subagent`、`@actspace/official-skills`、`apps/cli`、`apps/desktop`、`scripts/`、设计文档

**用户能感知到的变化：**

- Agent 自己在插件仓库开分支 `edit/<key>`、在登记的 worktree 里改、提交、跑检查，再调 `plugin_edit_submit` 申请上线。底座只管登记、试合、检查和上线，不再替 Agent 提交，也不往分支里合 `main`。
- 用户批准后才合进 `main`。合并保留 Agent 的每次提交，再加一条合并提交。
- `main` 往前走之后，底座对所有评估中、待审核、排队中的改动重新试合。合不上的改动变成「需要更新」，页面写明冲突文件，原会话收到通知，在自己的 worktree 里合入 `main` 后重新申请。合得上的不受影响。
- 拒绝和放弃都留档：底座在分支头加一条收尾提交，挂到 `refs/archive/`，说明里带理由。用户一侧的「放弃」去掉，改成「需要更新」「生效失败」的行上也能拒绝。
- 找问题的输入减到三种（历史会话、Harness 指标、改进历史）。「值得关注」的规则从 10 条减到 7 条。改进历史每行带 `ref`，工程师用 git 读被拒改动的执行计划和理由。
- 评估按 Agent 出题：公开题加这个 Agent 自己的题，用名册里这个 Agent 的模型。云端环境从 Daytona 改成 Modal。
- 自进化页和统计页跟着改。

**Key Actions（按包，括号内是提交）：**

- **批 0，检查抽成函数（`b6112a93`）**：`plugin-manager` 把原来私有的检查搬到 `check.ts`，导出 `checkPluginEdit`。命令行的 `check` 和底座的闸门共用它。失败项加可选字段 `check`，说明是哪一类检查没过。
- **B 权限（`d243be1b`，单独一个提交）**：`bash` 的工作目录除工作区外，可以是插件仓库目录和本会话登记的 worktree，别的会话的不行。沙箱可写范围加上本会话的 worktree 和仓库的 `.git`，`.git/hooks`、`.git/config` 和 `main` 的检出文件仍不可写。收回登记时终止还在用它的命令。目录：`tool-runtime/src/permission/`、`tool-shell/src`、`sandbox/src/policy.ts`、`execution-safety/` 三份设计。
- **B 仓库（`001764a8`）**：新仓库写入导航版 `AGENTS.md`、仓库规矩、设计规范索引、执行计划写法和模板、`scripts/check.sh`；旧仓库补一次。仓库自己的 git 配置写入固定的 `ActSpace` 身份、停用 hooks、不签名。`actspace-docs` 的 `workflow.md` 改成只写怎么开始。目录：`harness-repo/src/templates/`、`repo.ts`、`git.ts`、`official-skills/skills/actspace-docs/`。
- **C 规则（`76bfd610`）**：删 `skill-never-read`、`context-churn`、`mis-sleep` 三条规则和阈值，背后的数字保留；工程师输入去掉 `contextSource`。目录：`shared/src/harness-stats.ts`、`stats-read-model`、`harness-engineer`。
- **D 评估（`1d1de3ae`）**：`HarnessEvaluationRequest` 加 `agentId`，题目、结果目录（`eval/agents/<agentId>/<改动名>/`）、模型都按它走；环境检查 `daytona-api-key` 换成 `modal-token`，云端不查 Docker，Harbor 缺 Modal 附加包时给出安装命令。目录：`harness-evaluation`、`shared/src/harness-evaluation.ts`。
- **A 流程主体（`df81fb99`，75 个文件）**：
  - `plugin_edit_start` 只登记，新增 `plugin_edit_copy`（加进子 Agent 不能用的工具名单）。
  - 申请上线先看守 `main`，再核对分支和 worktree、未提交改动，记下 `submittedCommit`，试合并检查构建。
  - 修改记录 `schemaVersion` 升到 2，版本 1 的记录整份移到 `harness/state/edits-v1/`，不转换、不删。
  - `expired` 改名 `needs-update`，历史条目加 `ref`，`abandon` 从服务、桥和 Host 路由里删掉。
  - 没装起来的 Agent 也能查文字（`harness_inspect` 的 `context`）。
  - 目录：`plugin-manager`、`harness-repo`（`merge.ts`、`main-head.ts`、`trial.ts`）、`runtime/src/harness/`、`shared/src/harness-evolution.ts`、`scripts/test/`。
- **B 检查命令（`fe517bc2`）**：`apps/cli` 加 `check --worktree <目录> [--json]`，只读、不占写锁，通过退出 0、不通过退出 1、用法或环境不对退出 2。启动器 `plugin-check.sh` 随包分发，路径通过 `ACTSPACE_PLUGIN_CHECK` 放进 `bash` 的环境。用合并基点判断改过哪些公共包。
- **D 修复（`ee7c2bd6`）**：长改动名按带 Agent 前缀的仓库键校验；题集按真实目录归属过滤；任务结束后清洗任务目录；本机回环代理不传进 Modal 容器；两份评估文档跟上新流程。
- **C 提示词和改进历史（`854b4ba7`）**：提示词写进分析规则（会话分给子 Agent 只取证据，工程师自己归并和回查；进插件仓库先读 `AGENTS.md`；执行计划写来源会话和数字）；改进历史每行带 `ref`，拒绝理由和放弃原因不分发起方式都带上；`contextSnapshot` 改用查文字的新入口。
- **E 桌面端（`daf480b8`）**：「已过期」改「需要更新」；该行和生效失败的行可拒绝，没有批准按钮；历史显示放弃原因和用户的理由；云端文字改 Modal；统计页去掉三条已删规则。
- **审查后的三处补修（`63b23cea`）**：等空闲的续做被重启接手时采纳评估基线；续做再次失败时通知原会话；恢复说明限定适用的状态。
- **验收中查出的修复**：
  - `9b05ec5f`：容器连接改用按版本固定前缀的变量名（`ACTSPACE_EVAL_CURRENT_*`、`ACTSPACE_EVAL_CANDIDATE_*`）；命令行包和当前 Harness 对不上时，第一次遇到就整次停。
  - `ada21df8`：检查命令在沙箱里直接挂载底座的 `main`，Host 没装全时退出 2；评估容器里的 CLI 按环境变量在内存里接模型。
  - `a0c49ec1`：工程师包一条按运行名额排队的测试改成等 `run` 事件；自进化页模拟场景补一条「需要更新」。

### Design Intent (Why)

读代码看不出来的决定：

- **底座的闸门自己查，不执行仓库里的脚本。** `scripts/check.sh` 是 Agent 能改的。用户批准之前由底座执行它，等于在沙箱外跑没批准过的代码。所以申请、试合、批准三处直接调 `checkPluginEdit`，脚本只给 Agent 自己用。
- **`main` 的看守。** Agent 能跑 git 之后，它的命令有能力直接改 `main`。运行中的版本是底座记下的选择，直接改 `main` 不会立刻生效，但下一次批准合并会把这些没批准过的提交一起带上线。底座每次自己写 `main` 之后把提交号记到 `harness/state/main-head`，申请、试合、批准前核对位置和检出是否干净。对不上就停，说明里写两个提交号，不自动修，回到记下的位置后自动恢复。运行中的 Agent 不受影响。
- **检查只看已提交的内容。** 配置、清单、文本按 git 引用读，源码和类型按检出目录读。有未提交改动时命令照常跑，只说一句事实并在 `--json` 里带 `dirty: true`；底座的闸门只认提交。
- **评估和上线认申请时记下的提交。** 之后再提交的不算数，要再申请一次。批准较早的版本时，之后的提交和草稿先存成 `refs/snapshots/` 下的快照再清理，不进改进历史。
- **生效分步记录。** 动 `main` 之前先记下要做的事（`<name>.apply.json`），全部成功才清理；中途失败后同名重试接着做，不重复合并。起因是审查复现了「合并已成功但批准选择没写成，重试时依据已被删」。
- **用户一侧不放弃。** 放弃是工程师对自己改动的决定，必须写原因。用户只有批准和拒绝，拒绝理由选填。拒绝和放弃的收尾相同。
- **不兼容旧记录。** 版本 1 的记录整份移开，不转换：旧流程由底座提交，新流程由 Agent 提交，两者的分支和 worktree 状态对不上。
- **试合要 git 2.38 以上。** 用 `git merge-tree --write-tree`，不动 worktree 和分支；版本不够时报清楚。
- **评估遇到命令行包和 Harness 对不上，整次停。** 对不上时每道题都挂在同一处，原先要把全部试验跑完才落到「未评估」。现在第一次遇到就停，并说明要重打 Linux 命令行包。
- **容器里的 CLI 按环境变量接模型，密钥不落盘。** 评估容器是空数据目录，只能靠适配器传进来的连接。CLI 在内存里接上，数据目录里已配置的同名连接优先。变量名不再用连接编号拼接（编号里有冒号、点和中文，大写后过不了校验）。
- **云端和按 Agent 的评估改动合成一个提交。** 两处改动在 6 个文件里交叠，拆开后中间的提交编译不过。要退回 Daytona 时正向改回，不靠 revert。
- **步骤写在插件仓库里，不写在工具说明里。** 工具说明只写工具做什么；开分支、提交、跑检查、`main` 前进后怎么更新分支，写在仓库规矩里，Agent 进仓库先读 `AGENTS.md`。
- **一次改动的设计规范和执行计划留在插件仓库。** 跟着分支走，上线后留在仓库里，工程师以后可以用 git 读到。
- **提交分包，中间提交单独编译不过。** 页面接口一变，工程师包和桌面端要一起跟，所以全仓验证跑的是每一批提交完之后的状态，不是每个提交。
- **去掉三条规则时保留背后的数字。** 规则可以删，统计页仍显示这些数字。

### 两轮独立审查

没参与实现的审查者对照约定、设计和验证表逐条复现。

- **A、B**：必须修 5 条、应该修 8 条。必须修的是：批准较早版本时删掉后续草稿和分支；新 Agent 创建失败时已合并、重试找不到审阅文件；保存批准选择失败后重试依据被删；版本 1 迁移被打断后每次打开都失败；评估没退出时再次申请，新版本直接进入待审核。应该修的有：未加载 Agent 的评估基线取 `main`、重启恢复评估遇到脏检出不再评估、并行修改时 CLI 把别人新上线的包误报成本分支改过的公共包、同名新修改接管旧工作树、暂存区独有的版本无法从归档恢复、面向模型的失败文字里带操作步骤、复制工具默认目标名说明有误、官方说明的提交与检查顺序和仓库规矩相反。全部认下并修（主要进了 `df81fb99`、`fe517bc2`）。其中十条由审查者用原复现脚本复查两次：第一次复查留下 1 条没修好、新问题 5 条，修完后第二次复查留下三条小的（续做被重启接手时没采纳基线、续做再次失败时没通知原会话、恢复说明没限定状态），由 `63b23cea` 修完，审查者确认 3/3。
- **C、D**：必须修 3 条、应该修 4 条。必须修：长改动名在评估入口被拒；题集目录别名把别的 Agent 的题带进来；Harbor 自己写的文件里留有 Modal 登录值。应该修：回环代理交给 Modal 容器、普通会话发起的修改拒绝理由没进改进历史、小改动的执行计划可以漏掉会话和数字、评估文档仍把提交同步交给 Host。全部修在 `ee7c2bd6` 和 `854b4ba7`。

### 验证

主会话在每批之间跑全仓验证：重新生成、`pnpm build`、全仓类型检查、`pnpm test`、`pnpm test:scripts`、契约矩阵、`pnpm check:packages`、`pnpm check:docs`、lint、`./scripts/ci.sh`。第四次全仓验证在 `63b23cea` 全过。验收第 0 组在 `63b23cea` 起点重跑 `pnpm build`、`./scripts/ci.sh`、`pnpm check:docs`、`pnpm check:packages`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`，全部通过。`63b23cea` 之后的三个修复在提交前又跑了一遍全仓验证（第六次）：其余各步全过，`pnpm test` 的 101 个包里只有 `packages/space/space` 的 `server-member.test.ts` 一条失败，见遗留。

全仓验证中查出并已处理的几处：space 的一条测试直接往 `main` 提交被看守挡住（测试改成草稿放独立分支，看守不变）；`plugin-manager` 对 `harness-repo` 的错误类用了 `instanceof`；`scripts/test/` 两份进程级测试没跟上新流程；B 的打包脚本让一条部署测试失败；契约矩阵过期。Runtime 的 `agent-factory-plugin.test.ts` 超时和这次改动无关，是测试依赖本机装没装 Codex。

### 验收

验收只用开发版数据目录，开始前整份备份。界面操作用 playwright-core 连 Electron 做，会话事件和 git 状态另核对，没用原生 Computer Use。验收期间本机代理一度不可用，恢复后复跑。

各组结果（通过的写在前面，没通过和没做的在组名里写明）：

- **第 0 组**：构建和检查命令全部通过（见上）。
- **第 1 组（流程与检查、权限）**：Agent 在登记的 worktree 里自己开分支、提交、检查、申请上线，批准后 `main` 第一父链多一条合并提交、保留工程师提交，分支和 worktree 收尾，新增的工具说明在下一轮请求里生效。检查命令对好的 worktree 退出 0，对坏导入退出 1 并报文件和行，有未提交改动时退出 0 且 `dirty` 为真，没有 `ACTSPACE_PLUGIN_CHECK` 时退出 2。底座会话申请新增工具、批准后留下，实际调用成功。沙箱里能在插件仓库和自己的 worktree 里跑 git，写 `.git/hooks` 被拒，用别的会话登记的 worktree 当工作目录被拒。1.1b 的旧版本曾被本地检查拒绝已启用工具的说明（已修），`a0c49ec1` 复验同一内置工具的新增说明通过。
- **第 2 组（找问题）**：手动运行和自动补跑均完成；工程师的输入只有历史会话、Harness 指标、改进历史三份；被拒绝改动的计划和理由经改进历史读得到。2.3 不通过，见遗留。2.4 没验证，见遗留。
- **第 3 组（试合、拒绝、看守，含 3.1b、3.4a、3.4b；3.4c 没做）**：同一个 Agent 的两条改动，先批准的上线后，另一条显示「需要更新」、冲突文件和拒绝按钮，没有批准按钮，原会话收到通知并领取；不相干的改动不受影响。拒绝带理由，历史显示「已拒绝」和理由，归档有原提交、执行计划和收尾提交。`main` 被改动后，申请被挡住并报两个完整提交号，Agent 的已有工具仍可用，核对只多一个空提交后用带旧值保护的 `update-ref` 恢复，之后申请成功。批准较早版本时只合申请时的提交，之后的提交和草稿存进 `refs/snapshots/`，不进改进历史。
- **第 4 组（评估，含 4.2a、4.2b、4.3；4.2c、4.3b 不通过，结果见下一节）**：Agent 的题（3 道 Harbor 题）格式通过解析；评估配置里是公开题加这个 Agent 自己的题，两版用同一模型；没有自建题的 Agent 只用公开题；公开题 `terminal-bench-sample@2.0` 经 Harbor 独立下载成功（10 道）。
- **第 5 组**：5.1 通过，页面切到云端后列出 Python、Harbor 缺 Modal 附加包、缺 `~/.modal.toml` 或两个 Modal 变量，不列 Docker。
- **第 6 组（统计页与页面）**：「值得关注」不再出现已删的三类提示；规则保留 7 种；自进化页在浅色和深色两个主题下，「需要更新」行和运行设置（含 Modal 文案）都没有溢出和重叠。

### 第 4 组真跑评估、3.1b、3.4、4.2b、回放

最终结果：56 项，49 项通过，3 项不通过，4 项没做。

- **评估花费和中途换题**：
  - 最初按默认设置真跑，题集是公开题 `terminal-bench-sample@2.0` 加 Agent 自己的题。读文件 Agent 那次 26 个试次约 8800 万 token，其中 `regex-log` 占 52%（有一个试次单独用了 4570 万 token），`chess-best-move` 占 22%，`build-cython-ext` 和 `polyglot-c-py` 各约 10%。Agent 自己的 3 道题合计约 0.1%，每题约 1.6 万 token、33 秒。两道 qemu 题每次都在构建镜像时失败。Ping Agent 那次 20 个试次约 4950 万 token。
  - 用户反馈 DeepSeek 已花掉 17 元，评估挡住了开发进度。花费来自公开题集，不来自流程本身。
  - 决定：停掉这两次评估，验收只用 3 道简单的本地题把流程走通一遍。设置在验收结束后恢复为本机、`terminal-bench-sample@2.0`、每题 2 次。默认题集的花费怎么控制（按题限 token 或时间、默认不带公开题等）不在第四版范围，记在 `docs/todo.md` 的评估 V3 下面。
- **3.1b 通过**：两位工程师在改动变成「需要更新」后都收到通知，在各自的 worktree 里合入 `main`、更新计划并重新申请。重新申请后评估启动，评估被主会话中断，两条改动都回到待审核。
- **3.4a、3.4b 通过**：
  - 用 3 道简单的自建题评估读文件 Agent 的一条改动，当前版 6/6，候选版 3/6。下降 0.5 超过 1/6，判为变差。修改回到编辑中，工程师收到通知。
  - 工程师改完后重新申请。重新申请后自动起的那次评估被主会话中断（未评估，Harbor 退出码 130 来自人工中断），这条修改停在待审核。
- **3.4c 没做**：工程师的运行记录只读，没法给它发「放弃」的指令，没有发生放弃。放弃原因进历史这条没在真实应用里验到。
- **4.2b 通过**：正式报告列出本机共用目录和读文件 Agent 自己的目录，各 3 题，当前版和候选版各 6 个试次，模型是 Agent 自己的 `deepseek-flash`。一次评估实际 120.9 秒。回放一次约 545 秒。
- **4.2c 不通过**：3 条回放里，1 条当前版在 `apt-get update` 和装依赖时退出 100（NetworkConnectionError），没有结论。另两条是变好。归为环境问题，没有再跑。
- **4.3b 不通过**：评估中的修改在页面上没有取消入口，「处理中」和后台任务里都没有。主会话只能中断对应的 Harbor 进程来停。
- **2.3 不通过，2.4、5.2、5.3 没做**：原因见下面的遗留和未验证。
- **已观察到的**（修复前的环境里的首次评估）：
  - 没有自建题的 Ping Agent，10 题剔除 4 题（容器内 apt 和镜像拉取失败），6 题当前和候选都是 3/6，下降 0，没超过 1/6，页面显示持平、评估通过。
  - 读文件 Agent 的 13 题剔除 8 题，有效题 5 题少于一半，按设计「未评估」。
  - 首次评估后的 5 个回放，容器里 `apt-get update` 因本机代理不可用报 502，没有执行到比较。
  - 验收期间每题试次数暂调为 1 次以节省消耗，结束后已恢复 2 次，所以这些分数不能当稳定结论。
- 早期验收还暴露过两个旧环境问题，都已不再出现：容器里的 Linux 命令行包是 12 月 5 日打的旧包（Host 共享服务 29 项，当前源码 32 项），按提交后的 HEAD 重打后，评估能正常进入 Harbor；容器里的 CLI 取不到环境变量里的模型，由 `ada21df8` 修。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - Modal 云端真跑（5.2、5.3）。本机没有 Modal 登录信息；环境检查、任务配置、缺什么写明已验到，真实云端任务、日志里没有登录值、耗时和账单没有验。
  - 默认题集（公开题加 Agent 自己的题）的真实评估没有跑完：两次都因花费过高被中断，没有正式分数。流程只用 3 道简单的本地题走通了一遍（读文件 Agent，当前版 6/6、候选版 3/6，判为变差）。
  - 3.4c：工程师主动放弃一条修改、放弃原因进历史、归档里有收尾提交，没在真实应用里验到。工程师的运行记录只读，发不了放弃指令。
  - 不同模型下评估选哪个模型的优先级没验：验收按用户要求保持默认模型。
  - 2.4：没有合适的样本（要有历史、当天没跑过普通对话、工程师实际查询该 Agent 的 Agent）。下次先核对该 Agent 当日未运行普通会话，再从工程师的轨迹核对 `harness_inspect` 的 `context` 返回了该 Agent 的实际文字。
  - 空闲前应用重启、续做再次失败这几条恢复路径只有自动化测试覆盖，验收步骤里没有在真实应用里走。
  - 沙箱对 `.git/hooks`、`.git/config` 和 `main` 检出文件的写保护只在 macOS Seatbelt 上实跑过。
  - 打包后的 Electron、用户的正式版没有验。
- **遗留**：
  - 工程师没有把会话分给子 Agent：默认模型 DeepSeek-V4.1-Flash 自己读完了 6 个真实会话。提示词里写有「默认把会话分批交给子 Agent 阅读」，实际收到的系统提示词也有这句，工具清单里有 `agent` 和 `agent_fork`。这是模型行为，没改代码和提示词。要验分派、交回原话和回查流程，需要换更强的模型。
  - 评估期间页面上没有取消入口：「处理中」和后台任务里都没有（4.3b）。主会话只能通过中断对应的 Harbor 进程来停。
  - 回放依赖容器里联网装依赖（4.2c）：3 条回放里 1 条当前版在 `apt-get update` 时退出 100，没有结论。验收时没有再跑这条回放。
  - `packages/space/space` 的 `server-member.test.ts` 在全仓并行跑测试时偶发失败（第六次全仓验证里挂了一条），和这次改动无关。
  - 默认题集带公开题时一次评估花费很高，控制办法（按题限 token 或时间、默认是否带公开题）不在这版范围，记在 `docs/todo.md` 的评估 V3 下面。
  - 评估 V3（`docs/todo.md`）不在这版范围内。

### Files Modified

- `packages/harness-evolution/plugin-manager/src/{edits,check,activation,restart,tools,texts,passive,refresh}.ts`
- `packages/harness-evolution/harness-repo/src/{merge,main-head,trial,edits,contracts,repo,git,evolution-history}.ts` 和 `templates/{agents-md,docs,check-script}.ts`
- `packages/harness-evolution/harness-evaluation/src/{service,environment,harbor,redact,replay,results,storage}.ts` 和 `actspace_agent.py`
- `packages/harness-evolution/harness-engineer/src/` 的提示词、改进历史、输入和服务
- `packages/stats/stats-read-model/src/`
- `packages/core/runtime/src/harness/`、`packages/core/runtime/src/startup/`
- `packages/core/tool-runtime/src/permission/host-writable-roots.ts`、`packages/shell/tool-shell/src/{plugin,node-ports}.ts`、`packages/sandbox/sandbox/src/policy.ts`
- `packages/util/shared/src/{harness-evolution,harness-stats,harness-evaluation}.ts`、`desktop-bridge/`、`host-protocol/`
- `packages/subagent/subagent/src/preset.ts`
- `packages/skill/official-skills/skills/actspace-docs/`
- `apps/cli/src/runtime-v2/{check-command,host-adapter,environment-model}.ts`、`apps/cli/plugin-check.sh`
- `apps/desktop/src/renderer/components/harness-evolution/`、`apps/desktop/src/renderer/mock/`
- `scripts/package-agent-cli.mjs`、`scripts/release-package.sh`、`scripts/verify-service-package.mjs`、`scripts/test/`
- `docs/design-docs/自进化的方案设计/`（V1-02、V1-03、V1-04、V2-02、V2-03、V4-02、评估 V2 框架）、`docs/design-docs/execution-safety/`
