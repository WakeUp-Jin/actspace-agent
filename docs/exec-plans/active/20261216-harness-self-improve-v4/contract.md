# 实现约定

几个包必须做成一样的接口和行为。设计在 [V4-02](../../../design-docs/自进化的方案设计/V4-02-自我改进-修改检查与上线.md)、[V4-03](../../../design-docs/自进化的方案设计/V4-03-自我改进-发现问题.md)、[评估 V2](../../../design-docs/自进化的方案设计/评估-V2-框架.md)，这里不重复，只写设计文档里没有、但各包要对齐的东西。

- 2026-12-16 用户已确认全部小节。
- 这份文件只由主会话改。执行者发现它和代码对不上，停下写进交回。
- 行号是 2026-12-16 的，对不上时按符号名找。

## 1. 工具

名字不变，底座做的事变少；多一个复制工具。定义在 `packages/harness-evolution/plugin-manager/src/tools.ts`。

| 工具 | 入参 | 底座做什么 | 底座不再做什么 |
|---|---|---|---|
| `plugin_edit_start` | `name`、`purpose` | 登记这次改动：定下它属于哪个 Agent（底座会话里先预留一个新 Agent 的编号，和现在一样），放开第 2 节的权限。返回插件仓库目录、约定的分支名 `edit/<key>`、约定的 worktree 目录、这个 Agent 在仓库里的目录，和一句「先读仓库的 `AGENTS.md`」 | 不开分支，不建 worktree。`copy`、`bundle`、`revert` 三个入参删掉 |
| `plugin_edit_copy`（新增） | `name`，`copy?`、`bundle?` | 把一个内置插件或一个公共插件包复制进这次改动的 worktree，复制的做法和现在 `plugin_edit_start` 的 `copy`、`bundle` 一样。worktree 还没建时报错 | 不提交 |
| `plugin_edit_submit` | 不变：`name`、`summary`、`reason?`、`evidence?`、`replay?` | 申请上线，见第 5 节 | 不提交，不把 `main` 合进分支 |
| `plugin_edit_discard` | 不变：`name`、`reason` | 放弃，见第 7 节 | |
| `harness_inspect` | 不变 | 历史条目多一个 `ref`（第 7 节）；`context` 对没装起来的 Agent 也能答（第 10 节） | |

- `key` 的算法不变（`harness-repo/src/agent-layout.ts`）。分支名和 worktree 目录是约定：申请上线时底座核对分支 `edit/<key>` 存在、约定目录里的 worktree 在这条分支上。
- `plugin_edit_copy` 加进子 Agent 不能用的工具名单（`packages/subagent/subagent/src/preset.ts` 的 `BLOCKED`）。
- 工具说明只写这个工具做什么。步骤（开分支、提交、跑检查）写在插件仓库的文档里（第 11 节），不写在工具说明和报错里。

## 2. Agent 自己跑 git 要放开的权限

现在 Agent 跑不了 git，被四处挡住：仓库 `AGENTS.md` 里的文字，文件工具对 `.git` 的硬拒绝，`bash` 的工作目录必须在工作区里，沙箱的可写范围。改成：

- **`bash` 的工作目录。** 除工作区外，还可以是插件仓库目录（`harness/repo`）和本会话登记过的改动的 worktree。命令的审批规则和在工作区里一样。别的会话登记的 worktree 不行。
- **沙箱的可写范围。** 加上本会话登记过的 worktree，和插件仓库的 `.git` 目录；`.git/hooks`、`.git/config` 仍然不可写。`harness/repo` 里 `main` 的检出文件不可写。
- **文件工具不变。** `.git` 路径仍然拒绝写和删；worktree 里的文件照现在的登记可写。
- **git 的设置写进仓库自己的配置。** 底座在建仓库和升级仓库时写入：身份 `ActSpace <harness@actspace.local>`，`core.hooksPath=/dev/null`，不签名。Agent 的提交用这个身份。底座自己跑 git 时仍然带原来那组强制参数。
- **评估期间不再收回写权限。** 评估和上线认的是申请时记下的那个提交（第 5 节），之后再提交的不算数。
- **改动结束时收回。** 上线、拒绝、放弃之后，这次改动放开的权限都收回。

登记接口（B 已做，`tool-runtime` 的 `HostWritableRoots`）：登记用 `add(record.worktree, { allowDelete: true, sessionId: record.sessionId, pluginRepo: harnessPaths(dataRoot).repo })`，收回用 `remove(record.worktree)`。worktree 还没建时就可以登记。`tool-shell` 自己按会话查登记。A 在主体里接上，注意事项见 `tmp/reports/v4-b.md` 的「A 包接线」。

## 3. 检查

- **查的内容和现在一样，不新增。** 现在实际是五样：文件格式、导入、类型、组合、文本条目。另有两条一直就有的规则：别的 Agent 也在用的插件包要先复制再改；不能带底座一侧的条目。V4-02 第 6 节写的是「四样」，A 改文档时改对。
- **批 0：抽成一个函数。** A 把 `PluginEdits.#check`（`plugin-manager/src/edits.ts` 约 1068 行）里的检查搬到 `plugin-manager/src/check.ts` 并导出。入参：数据目录、要查的目录、它属于哪个 Agent（底座的不填）、取文本条目用的服务。返回失败列表。行为不变，现有测试照过。
- **批 0 的结果（2026-12-16）。** `@actspace/plugin-manager` 导出 `checkPluginEdit(input: PluginEditCheckInput): Promise<PluginEditCheckResult>`，结果是 `{ ok: true, value }` 或 `{ ok: false, failures: EditFailure[] }`。入参除了上面四样，还要：`branch`（读配置、清单、文本用的 git 引用，传提交号，不传字面量 `HEAD`）、`worktree`（读源码和类型用的检出目录）、`approvedCommit`、`sharedModules`、`typesRoot`、`base`、`builtinEntries`、`compatibility`。每一项从哪里取、怎么只读启动，见 `tmp/reports/v4-a-batch0.md` 的「B 包接入」。
- **检查看的是已提交的内容。** 配置、清单、文本按 git 引用读，源码和类型按检出目录读。worktree 里有未提交的改动时，命令照常跑，在标准错误里说一句「有未提交的改动，配置和文本只按已提交的内容检查」，`--json` 的结果里带 `dirty: true`。底座的闸门只认提交（第 5 节）。
- **失败项只报哪里不对。** 哪一样检查、文件、行、列、说明。「哪一样检查」是 `EditFailure` 上新加的可选字段 `check`，`checkPluginEdit` 返回的每个失败项都填：`"format"`（文件格式）、`"imports"`（导入）、`"types"`（类型）、`"composition"`（组合）、`"texts"`（文本条目）、`"shared-bundle"`（公共插件包没先复制）、`"host-entry"`（带了底座一侧的条目）、`"agent-directory"`（改了别的 Agent 的目录，`file` 是仓库相对路径；审查后加）。`stage` 不变。A 加字段并填；发现还有别的类别就加一个值，告诉主会话。检查失败项上不再带「下一步该怎么做」的文字；`nextStep` 这个字段别处还在用，留着。
- **命令。** `apps/cli` 加 `check` 子命令：`check --worktree <目录> [--json]`。只读启动：不调模型，不联网，不拿写入锁（`host-admin/.writer-lock`），只写临时目录。它调的就是上面那个函数。通过退出 0，不通过退出 1 并列出失败项，用法或环境不对退出 2。
- **启动器。** 应用把能跑这个命令的启动器路径放进 `bash` 的环境变量 `ACTSPACE_PLUGIN_CHECK`，开发版和打包版都要有。
- **仓库里的脚本。** `scripts/check.sh` 调 `"$ACTSPACE_PLUGIN_CHECK" --worktree <当前 worktree> "$@"`。没有这个变量时报错并退出 2。工程师可以往脚本里加自己的检查。
- **底座的闸门自己查。**　申请上线、试合、批准这三处，底座直接调同一个函数，不去执行仓库里的 `scripts/check.sh`。原因：脚本是 Agent 能改的，在用户批准之前由底座执行它，等于在沙箱外跑没批准过的代码。

## 4. 修改记录和状态

- `EditRecord`（`harness-repo/src/contracts.ts`）：`schemaVersion` 改成 2，加 `submittedCommit?: string`（申请上线时的分支头）。
- `EditStatus`：`expired` 改名 `needs-update`，其余不变。
- 启动时发现 `schemaVersion` 是 1 的记录：整份移到 `harness/state/edits-v1/`，不删，不转换；它的分支和 worktree 不动。

## 5. 申请上线、试合、批准

**申请上线（`plugin_edit_submit`）。** 按顺序：

1. 第 6 节的看守通过。
2. 分支 `edit/<key>` 存在，约定目录里的 worktree 在这条分支上，没有未提交的改动。否则退回并说明。
3. 把分支头记成 `submittedCommit`。
4. 试合：`main` 和 `submittedCommit` 合一遍，不动 worktree，不动分支（例如 `git merge-tree --write-tree`）。有冲突就退回，列出冲突的文件。
5. 对合出来的内容跑第 3 节的检查，再构建。不过就退回，带失败列表。
6. 对话里的改动：在这次工具调用里出审批卡，和现在一样。工程师提的改动：进 `evaluating`，评估的候选是第 4 步合出来的内容；结果是 `worse` 就回到 `editing` 并发消息（现在的做法），其余进 `pending-review`。

申请之后又提交了新东西的，要再调一次 `plugin_edit_submit`，从第 1 步重走；工程师提的改动重新评估。

**试合。** 底座每次让 `main` 前进之后，对所有 `evaluating`、`pending-review`、`approved-queued` 的改动重做第 4、5 步。

- 合得上：状态不变，原来的评估结果留着，不重跑（V4-02 第 9 节留到评估 V3）。
- 合不上：状态改成 `needs-update`，`statusNote` 写原因（冲突的文件，或没过的检查）；正在跑的评估停掉；给这次改动所属的会话发一条消息。消息走现在评估变差时的那条路（`queueRestartNotice`），加一种 `needs-update`，文本条目 `message/plugin-edit/needs-update`。
- 工程师收到后在自己的 worktree 里合入 `main`、解决冲突、跑检查脚本，再申请上线。

**批准。** 在仓库写锁里做：

1. 看守通过；状态是 `pending-review`（对话里的改动是审批卡上点了批准）。
2. 重做一次试合。上线的内容就是这次合出来、检查过的内容。
3. 先生效，成功之后才写进 `main`：这个先后、三种生效时机、失败后的回退和「重试」都沿用现在的做法。等待生效期间 `main` 又前进了，生效前先重新试合。
4. 写进 `main` 的方式从 squash 改成保留工程师的提交，再加一条合并提交。合并提交的说明沿用现在的固定字段（目的、触发、变更、验证、会话、Agent、依据、评估）。
5. 删分支和 worktree，收回权限，删记录，更新看守记下的位置，然后做试合。

## 6. `main` 的看守

放开第 2 节之后，Agent 的命令有能力直接改 `main`。正在运行的版本是底座记下的那次选择，不是 `main` 的头，所以直接改 `main` 不会立刻生效；但下一次批准合并时，这些没批准过的提交会跟着一起上线。看守挡的是这件事。

- 底座每次自己写 `main` 之后（建仓库、建或删 Agent 的配置、升级仓库规矩、合并），把 `main` 的提交号记到 `harness/state/main-head`。
- 申请上线、试合、批准之前核对：`main` 现在的位置和记下的一样，`harness/repo` 的检出是干净的。
- 对不上就停在这一步，说明里写出两个提交号；自进化页显示这句话。底座不自动修。`main` 回到记下的位置后自动恢复。
- 正在运行的 Agent 不受影响。

## 7. 拒绝、放弃和历史

- **拒绝。** `decide(id, "reject", reason?)`，理由选填。可以用在 `pending-review`、`needs-update`、`apply-failed`、`restart-failed`。失败的改动没有进过 `main`，不需要撤回。
- **放弃。** 工程师调 `plugin_edit_discard`，原因必填。
- **两者的收尾相同。** 底座在分支头上加一条收尾提交（worktree 里没提交的改动一起收进去），说明里是结果（已拒绝、已放弃）和理由；挂到 `refs/archive/<name>-<UTC 时间>`；删分支、worktree 和记录。
- **用户一侧没有「放弃」。** `HarnessEvolutionService.abandon` 删掉，桥和 Host 的路由一起删。
- **历史。** 上线的是 `main` 第一父链上带固定字段的提交（以前的 squash 提交字段相同，照样读得出）；拒绝和放弃的在 `refs/archive/`。

## 8. 页面接口

`packages/util/shared/src/harness-evolution.ts`：

- `EvolutionEditStatus`：`"evaluating" | "pending-review" | "approved" | "needs-update" | "failed"`。
- `EvolutionApplyResult` 的结果 `expired` 改成 `needs-update`。
- `EvolutionHistoryEntry` 加 `ref: string`（上线的是合并提交号，其余是归档引用的名字）；`abandonedBecause` 换成 `abandonedReason?: string`（工程师写的原因）。
- 服务去掉 `abandon`。

## 9. 评估

- **请求带上 Agent。** `HarnessEvaluationRequest`（`shared/src/harness-evaluation.ts`）加 `agentId?: string`。D 加字段并使用；A 在批 2 从 `PluginEdits.#evaluate` 传进来。
- **自己的题。** `harness/evolution/tasks/agents/<agentId>/` 下每个子文件夹一道题。直接放在 `tasks/` 下的不读。没有 `agentId` 的评估只跑公开题。
- **结果目录。** 评估插件读写的目录和 `writeEvaluationVersions` 写的对齐：`eval/agents/<agentId>/<改动名>/`，没有 `agentId` 时是 `eval/<改动名>/`。
- **模型。** 名册 `space.roster` 的 `get(agentId).model`，交给 `resolveModel`（带上 `connectionId`）；没设时用 `resolveDefaultModel()`。
- **云端。** 任务配置的环境类型从 `daytona` 改成 `modal`。环境检查的编号 `daytona-api-key` 改成 `modal-token`：有 `~/.modal.toml`，或者 `MODAL_TOKEN_ID`、`MODAL_TOKEN_SECRET` 都设了，算通过。云端不再要求 Docker；这时 `harbor` 这一项还要确认 Harbor 装了 Modal 的附加包，没装时在说明里给出安装命令。两个 Modal 变量不进日志。
- **云端要 x64 的 Agent 包。** 云端评估前确认有 `linux-x64` 的包；没有就按现在生成包的办法生成，生成不了时在环境检查里报出来。
- 不变：本机 Docker，上云前的确认，判定规则，每题 2 次、同时 4 道、最长 2 小时，回放只在本机。

## 10. 发现问题

- **规则。** `HarnessFlagRuleId`（`shared/src/harness-stats.ts`）去掉 `skill-never-read`、`context-churn`、`mis-sleep`，阈值表和 `flags()` 里对应的判断一起删。这三条背后的数字留着。
- **输入。** 工程师的输入去掉 `contextSource`。自进化页的常驻用量（`contextSnapshot`）留着。
- **查文字。** A 提供一个函数：按 Agent 的配置把它的 Harness 装起来，复制出文字的视图，再放掉。不调模型，不产生会话；不在空闲闸门里调用；先复制再放掉。`harness_inspect` 的 `context` 和 `contextSnapshot` 都用它。A 在交回里给出名字，C 在批 2 接上。
- **改进历史。** 清单每一行带第 8 节的 `ref`，清单开头写明插件仓库的目录，和「用 git 读这些引用和里面的文档」。清单仍然是最近 40 条。
- **提示词。** 编号 `harness-engineer/v1` 和文本条目 `system/harness-engineer/v1` 不变，内容按 V4-02 第 3 节和 V4-03 第 5、7 节重写。提示词里不写 git 的步骤，只写「进插件仓库先读它的 `AGENTS.md`」。

## 11. 插件仓库的内容和 Skill

- **新建仓库时写入**（`harness-repo/src/templates/`、`repo.ts`）：导航用的短 `AGENTS.md`；文档目录（V4-02 第 5 节）下的仓库规矩、设计规范的写法和索引、执行计划的写法和模板；`scripts/check.sh`。
- **仓库规矩要写到的事**：分支名和 worktree 目录的约定，怎么提交，什么时候跑检查，申请上线，`main` 前进后怎么更新分支，放弃。一次改动的设计规范和执行计划写在文档目录里，跟着分支走，上线后留在仓库里。
- **已有的仓库。** 缺仓库规矩那份文件时，底座在 `main` 上加一条提交「更新仓库规矩」：补上缺的文件，`AGENTS.md` 换成导航版。只做一次。
- **`actspace-docs`。** `references/workflow.md` 改成只写怎么开始：调 `plugin_edit_start` 登记，进插件仓库读 `AGENTS.md`，之后按仓库规矩做。`locate.md`、`recovery.md`、`verification.md`、`modify-builtin.md`、`SKILL.md` 的工具表跟着改。
- **生成的文件**（`references/api/`、`references/plugins/`、`shared-modules.generated.ts`）执行者都不改，主会话在每批结束时重新生成。
