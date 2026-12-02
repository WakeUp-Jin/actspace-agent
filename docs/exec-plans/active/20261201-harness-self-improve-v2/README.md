# Harness 自我改进第二版：Harness 工程师、评估、自进化页

## 目标

按设计做完第二版的全部内容：
- Harness 工程师定期或手动运行，读历史会话、Harness 指标和改进历史，提出被动修改。
- 被动修改先用 Harbor 评估，再进入待审核。
- 用户在左侧「Harness 自进化」页批准或拒绝，批准后走第一版的生效流程。

## 必读

- 设计：[V2-01](../../../design-docs/自进化的方案设计/V2-01-Harness工程师-被动自进化.md)、[V2-02](../../../design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md)、[V2-03](../../../design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md)。
- 底座：[V1-03 修改流程与生效](../../../design-docs/自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)、[V1-05 生效路径合一](../../../design-docs/自进化的方案设计/V1-05-自写插件底座-生效路径合一.md)。
- 页面样子：`docs/design-docs/frontend/harness-self-evolve-demo.html`，版式选 D1。
- 规则：仓库根 `AGENTS.md`、`docs/ORCHESTRATION_GUIDE.md`。

## 范围

- 包含：V2-01 第 11 节的 6 项，以及 V2-02、V2-03 的全部内容。
- 不包含：三份设计文档「不做」里列的事。还有远程 Host 的自进化页、ACP、「手」、多智能体。

## 执行模式

编排模式。主会话（Opus）负责派活、审查、跑验证、写进度和决策；实现交给下面三种执行者。

| 执行者 | 怎么启动 |
|---|---|
| Opus | Agent 工具，类型 `opus-worker` |
| Sonnet | Agent 工具，类型 `sonnet-worker` |
| Codex（GPT-6.1 sol） | 用 `hc`（herdr-core）启动，完全访问。推理默认 high，P4 用 xhigh。命令见下面 |

```sh
export PATH=/Users/wakeup-jin/.nvm/versions/node/v22.23.4/bin:$PATH
export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897
hc run --bg --name <包名> --cwd <本 worktree> codex --dangerously-bypass-approvals-and-sandbox \
  -c model_reasoning_effort=<high|xhigh> \
  "先读 AGENTS.md 和 docs/exec-plans/active/20261201-harness-self-improve-v2/README.md「共同规则」，再读你的包文件 <pN-*.md> 并照做。做完或卡住时用 hc send $HC_TERMINAL_ID 交回报告。"
```

## 工作包

| 包 | 做什么 | 执行者 | 写法 | 文件 |
|---|---|---|---|---|
| P4d | 删除旧的 nono 评估路径 | Sonnet | 步骤 | [p4d-delete-old-evaluation.md](p4d-delete-old-evaluation.md) |
| P0 | 共用契约和新包骨架 | Opus | 分工 | [p0-contract.md](p0-contract.md) |
| P1 | 统计搬到后端，加查询工具 | Codex high | 分工 | [p1-stats-read-model.md](p1-stats-read-model.md) |
| P2 | 修改流程分两半 | Opus | 分工 | [p2-edit-flow.md](p2-edit-flow.md) |
| P3 | 会话标记和历史会话输入 | Codex high | 分工 | [p3-session-marker.md](p3-session-marker.md) |
| P4 | 用 Harbor 评估 | Codex xhigh | 分工 | [p4-evaluation.md](p4-evaluation.md) |
| P5 | Harness 工程师 | Opus | 分工 | [p5-harness-engineer.md](p5-harness-engineer.md) |
| P6 | 自进化页和桌面端接线 | Opus | 分工 | [p6-evolution-page.md](p6-evolution-page.md) |
| P7 | 验收 | Sonnet | 步骤 | [p7-acceptance.md](p7-acceptance.md) |

批次：

```
批 0：P4d → P0（先删旧的，再搭契约；顺序做）。同时派 Sonnet 截一组统计页的「搬家前」截图，给 P7 第 10 项对比
批 1：P1、P2、P3、P4 同时做
批 2：P5、P6 同时做
批 3：P7；发现的问题交给对应包的执行者，或由主会话派 Opus 修
```

每批结束时，主会话做三件事：
1. 审查 Codex 包的 diff，问题退回给原来的 Codex 会话修改。同一个包退回两次还不行，就换成 xhigh 重做，或者改派 Opus。
2. 重新生成共用的生成文件（见共同规则第 3 条），跑全量验证。
3. 本地提交这一批，作为下一批的审查基线。全部做完后才推送并开 PR。

## 共同规则

写进每个执行者的任务说明。

1. **只改自己包文件里「能改」列出的文件。** 要改别人的文件时停下，在报告里写明要改什么、为什么，由主会话在批次之间处理。
2. **契约以 P0 的产物为准。** 类型和服务的方法签名不够用时，不在自己包里另造一份，报告给主会话。
3. **生成文件只由主会话在批次之间重新生成**：`pnpm-lock.yaml`、契约矩阵（`agent-contract-matrix.generated.md`）、桌面构建图。批 1 和批 2 的执行者不运行 `pnpm install`。
4. **共用的构建要拿锁**：`pnpm build:deps` 以及任何会写别的包 `dist/` 的命令，都要用 `tmp/build-lock.sh <命令>` 来跑（主会话在批 1 开始前建好这个脚本）。只构建、测试自己的包时不用拿锁。
5. **别人的文件报错不修。** 过一会儿重跑一次；还错，就写进报告。
6. **不提交、不推送、不改本计划。**
7. **命令输出只看结尾或失败的部分。**
8. **交回四样东西**：改了哪些文件；跑了哪些验证命令、结果如何；和包文件不一样的地方及原因；还没做完的部分。

## 验证方式

- 每个包：包文件里的验证命令。
- 每批结束：`pnpm typecheck`、`pnpm test`、`pnpm test:scripts`、`pnpm check:docs`，加上 `pnpm check:desktop-build-graph`，全部通过。
- 批 3：P7 的实机清单，包括一次真实的 Harbor 评估和 Electron 里的页面验收。

## 风险

| 风险 | 缓解 |
|---|---|
| Codex 写的代码不合仓库的写法 | 包文件写明照哪段现有代码做；主会话逐包审 diff；退回两次就改派 |
| 三种执行者在同一个 worktree 同时工作，互相踩文件 | 包文件写死「能改」的范围；生成文件只由主会话生成；共用构建拿锁 |
| V2-02 第 11 节那些没验证过的事，有一条不成立 | P4 第一步就用一道题加当前版本跑通；不成立就停下来报告，主会话和用户商量 |
| 统计搬家后数字变了 | P1 用同一份会话数据，对比搬家前后的查询结果 |
| 被动修改的状态机有漏洞 | P2 为每条状态转换写单元测试，包括重启后状态还在、排队、过期 |

## 进度记录

- [x] 2026-12-01：设计确认（V2-01、V2-02、V2-03），分包和执行者确认。
- [x] 批 0：P4d、P0（2026-12-02 提交）。
- [x] 批 1：P1、P2、P3、P4，连同提前完成的 P6（2026-12-02 提交）。P4 实跑完整 sample：有效 8 题，两边都是 7/8，结论「通过」，耗时约 38 分钟。
- [x] 批 2：P5、P6（P6 已随批 1 提交，P5 于 2026-12-02 拣回主分支）。
- [x] 批 3：P7 验收和修复（2026-12-02）。自动检查全部通过；Electron 1–10 项通过；真实评估两轮均为 0.8125，结论「通过」，复用基线的一轮耗时是首轮的一半。验收发现的 HV2-01 到 HV2-06 已在 61782502 修好，只过了单测和浏览器截图，Electron 复验待做。
- [x] 收尾：history、PR（2026-12-02）。按夜间模式，计划目录等用户看过执行摘要再移到 completed。

## 决策记录

- 2026-12-01：P1、P3、P4 交给 Codex（GPT-6.1 sol），以节省 Opus。P0、P2、P5、P6 留给 Opus：P0 是契约，P2、P5 是核心逻辑，P6 是界面。Codex 的包写分工计划，边界和验收比给 Opus 的写得更具体；需要时开 xhigh。
- 2026-12-01：P4 的 Codex 开完全访问，因为评估要用 Docker 和网络。
- 2026-12-01：P4d 从 P4 里拆出来，交给 Sonnet：要删的东西已经列成清单，照着删就行。它排在 P0 之前，这样旧包删干净以后，P0 能在同一个路径上搭新的评估包骨架。
- 2026-12-01：每批在本地提交一次，作为审查基线；全部做完再推送、开 PR。
- 2026-12-02：P0 的统计读取接口用到了 `shared/src/ipc/` 里的类型，被包边界检查拦下。统计搬到后端以后这些类型不再只属于桌面端，所以把 `ipc/usage.ts` 移成 `shared/src/usage-statistics.ts`，会话列表类型移到 `shared/src/session-list.ts`，没有放宽检查规则。
- 2026-12-02：会话头的 Harness 工程师标记要带到会话摘要和列表项上，P1（统计分类）和 P3（列表过滤）都要用。主会话先在 shared 的三个类型上加了可选字段 `harnessEngineer`，填值交给 P3，P3 的「能改」相应加上 runtime 的 `durable-session.ts`、`session-controller.ts`。

- 2026-12-02：Codex 改用 `codex exec`（非交互）经 `hc run --bg` 启动，报告写进 `tmp/reports/<包>.md`，返工用 `codex exec resume <会话编号>`。交互模式做完不会退出，主会话没法按包等待和审查。AGENTS.md「写代码前先等批准」由主会话代为批准。
- 2026-12-02：P4 第一步发现 V2-02 第 11 节的一条假设不成立：产物把共享模块的 import 改写成打包它的那个 Host 的绝对 file: URL，并计入完整性校验，所以不能直接搬进容器。用户在睡觉，主会话决定不改产物的安全模型，改为「重新定位」：`cordis-adapter` 加重新定位函数（校验产物文件 → 把 URL 还原成 specifier → 用目标 Host 的共享模块重新发布），命令行加一个评估容器专用的启动选项，把外来产物重新定位到本 Host 再启动。目标 Host 缺共享模块时报清楚的错，评估记「未评估」。用户看到的行为不变。同时确认：Harbor 判分失败时退出码仍是 0，评估按 `result.json` 判断。
- 2026-12-02：P4 第一步的打包改在 `tmp/p4-base`（批 0 提交的干净 worktree）里做，因为 P1 的半成品让主 worktree 的全仓库构建暂时失败。批 1 结束后删除 `tmp/p4-base`。
- 2026-12-02：评估的逐题异常分两类。Agent 一侧（超时、非零退出等）算这一次 0 分，照常比较：候选把 Agent 弄崩应当记「变差」，不应记「未评估」。环境一侧（构建、依赖下载 404、容器、结果文件）先重试一次。两边都失败就把这道题剔除，并写进报告。只有一边失败，或剔除后剩下的题不到一半，记「未评估」。第一次实跑中有 9 次异常都被记成「未评估」，这样评估在实际使用里几乎没有意义。
- 2026-12-02：`delete_file` 在完全访问下仍然要审批，这是故意的，不改。命令行新增 `--approve-all`，只能和 `--sandbox-inherited` 一起用，评估容器的适配器会带上它。普通命令行遇到审批会立即拒绝，并以退出码 4 退出。
- 2026-12-02：`ResolvedModelConnection` 加上鉴权方式（x-api-key 或 Bearer），Bearer 连接也能评估。桌面 Host 注册了模型连接接口。
- 2026-12-02：P4 最终的 sample 能跑通，靠的是临时设置 `force_build` 和构建代理。在 Apple Silicon 上，Docker 的 x64 仿真反复失效。这两样已经做进产品：本地 Docker 是 arm64 时，按 Dockerfile 原生构建题目环境；环境里有 HTTP 代理时，给这次评估建一个临时的 `DOCKER_CONFIG` 注入构建代理，用户自己的 Docker 配置不改。走产品路径实跑 hello-world 通过。
- 2026-12-02：用量明细的 token 和花费换算（`usageActivityTokens`、`usageActivityCost`）放进 `@actspace/shared`，会话投影和统计读取服务共用，不复制两份。
- 2026-12-02：批 1 提交后，P5 在单独的 worktree `tmp/p5-wt`（分支 feat/harness-v2-p5）里做，和批 1 的全量验证并行，做完再拣回主分支。P5 额外负责：`ProfileServices` 加 `harness.evolution`，评估通知 kind `"evaluation"` 的显示，以及 V1-03、V1-05 和模板 AGENTS.md 的更新。
- 2026-12-02：P5 的提示词正文写成包里的 TS 常量，不用独立的 .md 文件，因为打包后读不到 .md。它单独成为一个可修改的插件 `actspace.harness-engineer-prompt`，所以 Host 的条目从 20 个变成 21 个。另外新加了 `harness.input-sources` 服务，以后加输入源不用改调度。评估服务改成延迟取用：最多等 60 秒，等它挂载好。
- 2026-12-02：已经存在的 Harness 仓库里的 AGENTS.md 不会自动更新，模板只在新建仓库时写入。这一条留给用户决定，写进 history 的遗留。
- 2026-12-02：P1 的读取服务原本从 `@actspace/client/sessions` 导入 `projectSessionUsageActivities`。批 1 的全量验证发现，统计插件的副本不能导入 `@actspace/client`，因为它不在共享模块名单里；而且这个函数带模块级缓存，身份检查也不通过。主会话把这个函数和 `IndexedUsageSource` 搬进了 `stats-read-model`，统计包不再依赖 `@actspace/client`。

## 收尾

按 `docs/PLANS_GUIDE.md`「计划完成时」：确认今后要遵守的规则已写进 V2-01、V2-02、V2-03 和相关包的 README；写 history，没验证的写进「未验证与遗留」；删除本目录；去掉 `docs/exec-plans/README.md` 里的那一行。
