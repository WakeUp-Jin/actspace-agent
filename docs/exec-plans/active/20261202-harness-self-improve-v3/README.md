# Harness 自进化第三版：上下文自进化

## 目标

按设计做完第三版的全部内容：
- 发给模型的每一段文本都是一个文本条目，登记在文本登记表里。现在绕过引擎的文本也登记进来。
- 自写插件包可以只带 `context/` 下的上下文文件，对文本条目追加或覆盖；包可以带 Skill。走现有的修改流程，空闲后生效。
- 提交检查上下文文件；提交信息加「依据」「评估」；`harness_inspect` 加 `context` 查询；被动修改可以做会话回放。
- Harness 工程师会选改动种类；自进化页、审批卡、设置页、上下文面板显示上下文改动。

## 必读

- 设计：[V3-01 总览](../../../design-docs/自进化的方案设计/V3-01-上下文自进化-总览.md)、[V3-02 文本条目与上下文文件](../../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)、[V3-03 修改流程、评估与页面](../../../design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md)。
- 底座：[V1-03 修改流程与生效](../../../design-docs/自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)、[V2-02 评估](../../../design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md)、[上下文引擎设计](../../../design-docs/上下文管理引擎设计/agent-context-engine.md)。
- 写计划前的代码调查：[research/](research/)，每份带 file:line。包文件里写了该读哪几份。调查是 2026-12-02 在 `002c4229` 上做的，行号以当时为准。
- 规则：仓库根 `AGENTS.md`、`docs/ORCHESTRATION_GUIDE.md`。

## 范围

- 包含：V3-01 第 11 节的 8 项，以及 V3-02、V3-03 的全部内容。
- 不包含：V3-03 第 10 节「不做」里列的事。

## 执行模式和模型

编排模式。主会话负责派活、审 diff、跑验证、写进度和决策，自己不写实现。

| 执行者 | 用在哪 | 怎么启动 |
|---|---|---|
| 主会话：Claude Opus 5.5 | 编排、审查、批次之间重新生成共用的生成文件 | 当前会话 |
| Codex（GPT-6.1 sol） | 所有后端代码：A、B、D、E（xhigh），C（high） | `hc run --bg`，交互式、完全访问，命令见下面 |
| Claude Opus 5.5 | F：给模型看的文字（工程师提示词、`actspace-docs`、统一修改 C/D/E 写的新句子）。G：界面 | Agent 工具，类型 `opus-worker` |
| Claude Sonnet 5.5 | I：同步说明文档。H：全量检查、照清单验收、写 history | Agent 工具，类型 `sonnet-worker` |
| Codex（GPT-6.1 sol） | H 里的 Electron 实机验收（CDP） | 同上 |

```sh
export PATH=/Users/wakeup-jin/.nvm/versions/node/v22.23.4/bin:$PATH
export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897
hc run --bg --name v3-<包> --cwd <本 worktree> codex --dangerously-bypass-approvals-and-sandbox \
  -c model_reasoning_effort=<high|xhigh> \
  "先读 AGENTS.md 和 docs/exec-plans/active/20261202-harness-self-improve-v3/README.md「共同规则」，再读你的包文件并照做。报告写到 tmp/reports/v3-<包>.md，做完或卡住时用 hc send <主会话终端> 告诉主会话。"
```

Codex 用交互式会话跑（`docs/ORCHESTRATION_GUIDE.md` 第 80 行的做法），主会话用 `hc wait` 等、`hc read` 看；返工直接 `hc send` 给同一个会话，上下文还在。

## 工作包

| 包 | 做什么 | 执行者 | 写法 | 文件 |
|---|---|---|---|---|
| A | 契约和跨包接线：登记表的接口和最小实现、共用类型、各插件的 inject、`agent-factory` 和 `agent-runtime` 的接线。先交接口，主会话看过再接线 | Codex xhigh | 分工 | [a-contract.md](a-contract.md) |
| B | 上下文层：登记表的合并和常驻上限、引擎的应用步骤、工具说明和系统提示段的登记、「上下文文件」插件、Skill 和全局规则 | Codex xhigh | 分工 | [b-context-layer.md](b-context-layer.md) |
| C | 绕过引擎的文本：辅助提示词、对话里的固定文本、工具结果里的固定提示，逐个登记并改成向登记表取 | Codex high | 分工，附清单 | [c-bypass-texts.md](c-bypass-texts.md) |
| D | 修改流程：纯上下文包走通、生效时机、提交检查、审阅内容、提交信息、`harness_inspect` 的 `context`、会话记录的提交 id、Harness 工程师的输入源 | Codex xhigh | 分工 | [d-edit-flow.md](d-edit-flow.md) |
| E | 会话回放：挑会话、生成题、单独一次 Harbor 运行、匿名判定、写进报告；按模型取连接 | Codex xhigh | 分工 | [e-replay.md](e-replay.md) |
| F | 给模型看的文字：Harness 工程师提示词、`actspace-docs`、统一修改 C/D/E 新写的句子 | Opus | 分工 | [f-prompts.md](f-prompts.md) |
| G | 页面：先做演示稿给用户挑，再实现自进化页、审批卡、设置页插件包列表、上下文面板 | Opus | 分工 | [g-pages.md](g-pages.md) |
| H | 验收：全量检查、照清单验收、Electron 实机验收、history | Sonnet + Codex | 步骤 | [h-acceptance.md](h-acceptance.md) |
| I | 同步说明文档：上下文引擎设计、V1-02、V1-04、包 README | Sonnet | 分工 | [i-docs-sync.md](i-docs-sync.md) |

批次：

```
批 0：A。同时 G 只做演示稿（只写 docs/design-docs/frontend/ 下的新 HTML），交给用户挑
批 1：B、C、D、E 同时做。结束时主会话派 Sonnet 跑一条端到端：纯上下文包从提交到生效，模型在下一次请求里看到追加的那句话
批 2：F、I；G 按用户选的演示稿实现
批 3：H；问题按文件归属退回给原执行者，或由主会话派 Opus 修
```

每批结束时，主会话做四件事：
1. 逐个审查 Codex 包的 diff，不只看测试过没过。问题退回原来的 Codex 会话修改；同一个包退回两次还不行，改派 Opus。
2. 重新生成共用的生成文件（共同规则第 3 条），跑全量验证。
3. 把执行者报告里「和包文件不一样的地方」写进决策记录。
4. 本地提交这一批，作为下一批的审查基线。全部做完才推送、开 PR。

## 为什么这样分

- **A 先做，而且接线全归它。** B、C、D、E 都要往 `agent-factory-plugin.ts`、`agent-runtime-plugin.ts`、`default-harness.ts`、`manifests.ts` 和各插件的 manifest 里加东西。同一批里一个文件只能归一个包，所以这些接线在批 0 一次做完，批 1 的包只改自己包内部。
- **B 一个包管整个上下文层。** 登记表、应用步骤、工具说明登记、Skill 和规则是同一条依赖链。
- **后端代码都交给 Codex。** 用户要求控制成本（2026-12-02）。A、B、D 的规则在设计文档和调查报告里已经写到具体步骤；靠三处检查兜住：A 先交接口给主会话看；B、C 都要有"没有上下文文件时请求逐字节不变"的测试；D 每条检查规则都有不通过的用例。
- **C 交给 Codex high。** 每处的改法相同：登记默认文本，常量改成向登记表取。清单已经列好（research/q4）。
- **给模型看的文字集中给 Opus（F）。** C、D、E 新写的句子（提交检查的报错、`context` 查询的输出写法、工具说明里新加的话、回放判定提示词）先由 Codex 写草稿，F 统一改。现有文本只是搬家，原文不改。
- **说明文档给 Sonnet（I）。** 写给人看的同步说明，不涉及行为。
- **插件修改的通知文本归 D，不归 C。** 这几个文件 D 也要改。
- **E 交给 Codex xhigh。** 和第二版的评估同一套代码，要用 Docker 和网络。
- **F、I 放在批 2。** 提示词、`actspace-docs` 和说明文档要按做出来的实际行为写。
- **G 的演示稿提前到批 0。** 用户挑版式要时间，不挡批 1。

## 共同规则

写进每个执行者的任务说明。

1. **只改自己包文件里「能改」列出的文件。** 要改别人的文件时停下，在报告里写明要改什么、为什么，由主会话在批次之间处理。
2. **契约以 A 的产物为准。** 类型、服务方法、条目 id 的写法不够用时，不在自己包里另造一份，报告给主会话。
3. **生成文件只由主会话在批次之间重新生成**：`pnpm-lock.yaml`、契约矩阵（`agent-contract-matrix.generated.md`）、桌面构建图、`plugin-loader`、`actspace-docs` 的生成部分。批 1、批 2 的执行者不运行 `pnpm install`。
4. **共用的构建要拿锁**：`pnpm build:deps` 以及任何会写别的包 `dist/` 的命令，都用 `tmp/build-lock.sh <命令>` 跑（主会话在批 1 开始前建好）。只构建、测试自己的包时不用拿锁。
5. **别人的文件报错不修。** 过一会儿重跑一次；还错，写进报告。
6. **不提交、不推送、不改本计划。**
7. **命令输出只看结尾或失败的部分。**
8. **交回四样东西**：改了哪些文件；跑了哪些验证命令、结果如何；和包文件不一样的地方及原因；还没做完的部分。
9. **取文本的地方不吞错。** 登记表是必需的服务，生产环境里拿不到就是挂载失败，不悄悄用默认文本。只有库函数在没传登记表时（单元测试、离线工具）用自己的默认文本。

## 验证方式

- 每个包：包文件里的验证命令。
- 每批结束：`pnpm typecheck`、`pnpm test`、`pnpm test:scripts`、`pnpm check:docs`、`pnpm check:packages`、`pnpm check:plugin-catalog`、`pnpm check:desktop-build-graph`，全部通过。
- 批 1 结束：纯上下文包的端到端（见批次）。
- 批 3：H 的清单，包括一次真实的回放和 Electron 里的页面验收。

## 风险

| 风险 | 缓解 |
|---|---|
| 登记表加进共享服务后，Host 插件的装载顺序不对，`agent-runtime` 或 `desktop-app` 拿不到它 | A 的第一项就是接线加一个装载测试；A 的验证里跑一次桌面端 Host 的启动测试 |
| 应用步骤让每个请求的工具清单变了，提示缓存每轮失效 | B 加测试：没有上下文文件时，发出的请求和改动前逐字节相同；有上下文文件时，同样输入两次结果相同 |
| 工具结果的截断提示在热路径上，取文本变慢 | 登记表的取值是同步的、查已经算好的表；C 照 `docs/coding-standards/perf-memory-conventions.md` 写，`pnpm check:hot-path-reads` 通过 |
| 纯上下文包在检查阶段用占位产物，导致每次修改都被判成「空闲后」 | D 加回归测试：只改工具插件的修改仍然是「下一步」 |
| 回放的 Harbor 关掉判分后，汇总结果的格式和平时不同 | E 的第一步先用一个最小的会话跑通一次回放，不通就停下报告 |
| Codex 写的代码不合仓库的写法，或者遇到计划没写到的情况自己挑省事的做法 | 包文件写明照哪段现有代码做；A 分两步交付；主会话逐包审 diff；退回两次就改派 Opus |

## 进度记录

- [x] 2026-12-02：设计确认（V3-01、V3-02、V3-03，含写文档时定下的 12 项细节和调查后的 7 处调整），分包和执行者确认。
- [x] 2026-12-02：按用户要求调整执行者：A、B、D 改由 Codex xhigh；F 只写给模型看的文字；说明文档拆成 I 给 Sonnet。
- [x] 批 0：A；G 演示稿（`fc837cc0`，等用户挑方向）。
- [x] 批 1：B、C、D、E；端到端（`4970d5e5`，Sonnet 全量复验通过）。
- [x] 批 2：F（`a0b2ccb0`）、I（`804d8e8e`）；G 按用户选的方向（1A 2A 3B 4A 5A 6A 7A）实现（`a0ff3b64`），前端规范同步（`eae3c569`）；B 补工具和 Skill 的来源记录、`context.texts` 进 `ProfileServices`（`8218f6f0`），Sonnet 全量复验通过。
- [ ] 批 3：H 第 1–16 项完成（14 过、10/11 没覆盖留 Electron）；验收中修了依赖环 `c513b785`、三处观察项 `6a1dd564`、附件跳过原因 `b91b05b8`，修后冷构建 Linux 包一次通过。2026-12-03 Codex 开发版 Electron 跑第 17–20 项和第 10、11 项，除第 18 项的真实回放（Docker 没开）外全部通过，报告 `tmp/reports/v3-electron.md`；验收里发现的审批卡窄宽重叠、纯文本包误报内核插件已修（`587a73a3`）。剩用户周六亲手验收（`docs/todo.md`），history（第 21 项）等那之后写。
- [ ] 收尾：history、PR。

## 决策记录

- 2026-12-02：调查后定下的调整，已写进设计文档：只有已加载的工具是文本条目；同一次修改新写的工具只允许追加、只检查工具名；工具结果里的固定提示和引用文件的说明登记成 `message/`，报错文字不登记；规则段只换正文；Skill 覆盖的 `base` 按整个 `SKILL.md` 算；带附件的会话不回放，回放在评估之后单独一次 Harbor 运行；重启通知只记种类和变量。
- 2026-12-02：「上下文文件」插件的配置记包名和产物 id，不记路径（research/q1 第二节第 2 步的方案 B）。理由：批准记录里不存机器路径，升级重建时能跟着重映射。
- 2026-12-02：登记表是 Host 的全局插件（`loaders: host`），加进 Harness 的共享服务。「上下文文件」插件是 Harness 里的条目，把各个包的文件交给登记表，卸载时撤回。这样 Host 代码（会话标题、后台任务、`harness_inspect`）和会话里的引擎用的是同一份。

- 2026-12-02：后端代码全部交给 Codex（A、B、D、E 用 xhigh，C 用 high），Opus 只做给模型看的文字（F）和界面（G），说明文档给 Sonnet（I）。理由：用户要求性价比；前端和提示词质量差别大，留在 Opus。

- 2026-12-03 批 0：登记表的类型契约放在 `packages/util/shared/src/context-texts.ts`（浏览器也能用），服务实现和纯函数在 `@actspace/context-texts`。服务加只读 `preview(bundles)`，和线上用同一套合并逻辑，D 的提交检查用它，不另写合并。上下文文件以 `registerBundles` 一次整批交入（带顺序、上限、解析时的提醒），不逐包设置。
- 2026-12-03 批 0：A 的范围按需扩大过三次，都由主会话当场批准：已有包的依赖声明和 `source-registry.mjs`、`conversion.ts` 只加可选参数、9 个 `plugin.ts` 只同步 inject 数组。批 0 由 A 自己跑了生成器（loader、契约矩阵、共享模块表、actspace-docs 参考页、锁文件）。
- 2026-12-03：Codex 用 `tmp/codex.sh` 启动（绝对路径的 nvm codex，加 `--disable hooks`）。hc 启动的进程不继承当前 shell 的 PATH，会用到 homebrew 里坏掉的 codex；不加 `--disable hooks` 会停在 hooks 确认页面。

- 2026-12-03 批 1：常驻上限的配置名沿用 A 契约里的 `residentLimit`，不用包文件里的 `alwaysOnLimit`。
- 2026-12-03 批 1：同一次修改里新写的工具，它的 context 追加在提交时不计常驻额度（预览时这个条目还不存在），生效时由登记表计算，超额会出 `resident-limit` 提醒。没有为此扩展 `preview`。
- 2026-12-03 批 1：段的来源记录写 `contextTexts: [{bundle, mode}]`，G 把它映射到上下文面板的 `modifiedBy`。设置页的 Skill 来源读取器（`fixed-renderer-skills.ts`）要加「包」来源行，归 G。
- 2026-12-03 批 1：包 Skill 不用任何模块级状态。Harness 插件打包后是另一份模块副本，模块级的表 Host 读不到（`check:plugin-identity` 查出）。现在 Host 的 Skill 目录直接从 `context.texts` 快照的 `bundles[].skills` 和生效的贡献算出；`ContextTextBundle` 加可选的 `root`（包的绝对目录），用来找 Skill 正文和附件。
- 2026-12-03 批 1：只在库里、不被 catalog 当插件加载的包（`agent-loop`、`subagent`、`background-tasks`），它们的文本由 Host 的 AgentRuntime effect 唯一登记。曾把 `agent-loop` 文本登记在只有 CLI 才执行的 `plugin.apply` 里，导致桌面端从没登记过；现在有启动测试逐条断言全部 77 个旁路条目、核心条目和工具条目都在。
- 2026-12-03 批 1：轮中删除包时，本步结束的 reconcile 仍会处理冻结的旧工具定义。`apply-texts` 只覆盖仍有条目的工具和参数，已撤销的保留冻结时的原文；`get` 对未知 id 照旧报错，用来抓漏登记。
- 2026-12-03 批 1：默认 Harness 打包加 `createRequire` banner，Harness 插件可以带 CommonJS 依赖（`yaml`）。内置插件声明的 `configValidator` 会一起打包并映射到产物里；`context-files` 是第一个用它的内置插件。
- 2026-12-03 批 1：run 记录里的 `harness.commit` 来自进程内缓存（选代、应用、合并后更新），每个 run 不读仓库、不起 git 进程。
- 2026-12-03 批 1：回放首条探针失败的原因是 v2 旧包和旧 selection 不配套（缺 stats-query），不是规则或 Skill。正式双版回放和真实判定已跑通（结论 same）；用本 worktree 新打的 CLI 包复验留到批 3。
- 2026-12-03 批 3：harness-evaluation 不能依赖 session-transcript（会和 skill → official-skills 的开发依赖成环），转写渲染下沉到 session-journal。包边界检查的环检测把 devDependencies 也算进去。
- 2026-12-03 批 3：常驻 `used` 是包的有符号净贡献，负数显示“净减少 N 字符”；不提供“默认常驻总长”，因为 Agent/Chat 文本互斥，登记总长不等于实际常驻。包新增条目的 owner 是 `{kind:"bundle"}`，没有 `defaultDigest`。
- 2026-12-03 批 3：只有 default、没有 utility 路由时，回放判定不回退，记 `unknown` 并写明原因，评估照常。是否改成回退到 default 待用户定。
- 2026-12-03 批 2：G 和演示稿不一样的三处：回放轨迹是「复制轨迹路径」（桌面端没有打开评估目录的接口）；审批卡只写「常驻 +N 字符」（审阅内容里没有当前已用量）；不做「旧版基准」标记（没有数据）。文本对比在界面上用默认文本和最终文本按行重算，后端的整段替换 diff 只在文本太长时兜底。
- 2026-12-03 批 2：工具的来源记录放在 Context 内部的工具定义上，`toLlmInput` 去掉，请求字节和 `definitionDigest` 不变；Skill 的来源按 Skill id 记在段或目录来源上，只认 `package:<包名>`。
- 2026-12-03 批 3：只改 `context-files` 包列表的修改，审阅内容的 `kernelPlugins` 不列它（生效时机照旧空闲后）；「没有隔离」只在有插件代码文件时显示（`harness.yml`、包的 `context/`、`package.json`、`patch.yml` 不算代码）。副作用：用户手改 `context-files` 的其他配置也不再列为内核插件。
- 2026-12-03 批 1：给 F 的交接：submit 模板首行「修改名：{{name}}」审批卡要用，登记契约没有说明字段，F 要在工程师提示词和 actspace-docs 里写明这一行不能改。B、D、E 的新句子草稿在各自报告末尾。

## 收尾

按 `docs/PLANS_GUIDE.md`「计划完成时」：确认今后要遵守的规则已写进 V3-01、V3-02、V3-03、上下文引擎设计和相关包的 README；写 history，没验证的写进「未验证与遗留」；删除本目录；去掉 `docs/exec-plans/README.md` 里的那一行。
