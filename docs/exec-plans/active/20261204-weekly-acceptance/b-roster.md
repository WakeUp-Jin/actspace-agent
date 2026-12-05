# 包 B：名册与各 Agent 分开进化 B1–B7

## 前提

- 包 0 已完成；`$ACC/home/harness/agent-migration.json` 为 `done`（否则 B1 判「前提不成立」，其余照做）。
- 先读 `tmp/acceptance/research/r2-roster-evolution.md`：§0 磁盘位置、各项同编号小节（文案、触发提示词、磁盘对照）、「对 Codex 的实操建议」。
- 包 A 之后跑：用 A 里留下或建的 Agent 也行，但本包自己新建两个 Agent（下称 X、Y），不依赖 A。
- 造数统一用文本追加（`tool/read_file/description`），修改要「下一条消息」才生效，别在同一轮验证。会话内审批卡要手动批准。
- B5 和包 D 共用 Harness 工程师那次运行：若 `tmp/acceptance/reports/d-self-evolution.md` 显示 D 已跑过工程师，复用它的产出（页面上已有待审核条目），不要再跑一遍；没有才自己跑。B5 排最后，允许部分通过。

## 清单

| 编号 | 操作 | 预期 | 证据（截图/磁盘文件/日志） | 已知遗留 |
|---|---|---|---|---|
| B1 | 打开左栏「Agent 名册」，看排序，点开「我的 Agent」详情 | 「我的 Agent」排第一（origin=迁移）；配置区有「只读」角标和「看它的修改」；插件包与 `harness/repo/agents/<id>/harness.yml` 一致 | 截图、agent.json、harness.yml | 干净目录没有它，见包 0 S3 |
| B2 | (1) 新建 X（名字、说明、头像、模型）；(2) 编辑后保存；(3) 在「新建会话」里选 X 开始，发一句话；(4) 看左栏会话行头像和名字；(5) 把 X 拉进一个 Space 后删除 X，看影响说明；(6) 删后会话行名字 | toast「进名册了」「已保存」；`agents/<id>/agent.json` origin=用户新建、scope=global；会话 journal 有 `session/agent-set`；删除框写「它在 N 个 Space 里…」「名下有 N 条会话…」；删后显示「已删除的 Agent」+灰头像；局部 Agent 不在选择器里 | 截图、agent.json、journal | |
| B3 | 新建 Y。在 X 的会话里发：「用 harness_inspect 的 context 查询看 tool/read_file/description，然后用 plugin_edit_start 起一个修改，在 context/tool/read_file/description.md 追加一句『验收标记A』，plugin_edit_submit 提交。」批准；再发一条让它再查一次。Y 的会话同样做，但追加「验收标记B」 | `agents/<X>/context/tool/read_file/description.md` 含标记A，Y 的不含；Y 的是标记B；各自 `harness/state/agents/<id>/approved.json`；`git -C harness/repo log` 有 `Agent: <X>`、`Agent: <Y>` 各一条；X 会话 harness_inspect 看到标记A，Y 会话看不到 | 磁盘文件、git log、inspect 结果 | 「先复制公共包」只在单测层，本包不验 |
| B4 | 在普通会话（不属于任何 Agent）里发 B3 同样的提示词（标记C）。批准后看横幅和时间线卡；点「+ 留下」，弹窗里起名；选一次「不用」的对照（另开一条普通会话重做一次，点「不用」） | 默认名取目的前 24 字；横幅「这条会话现在属于…」；「留下它」弹窗名字空时「留下」置灰；留下后进名册（scope=global、有 promotedAt）；底座 `harness/repo/harness.yml`、`harness/state/approved.json` 不变（`git diff`/`cmp` 对前后）；再开一条普通会话查询看不到标记C；「不用」后「保持原样」 | 截图、agent.json、diff | 会话内批准时不起名，名在「留下」时起 |
| B5 | 用 X、Y 之外的若干条普通会话历史（带明显的重复模式，如总整文件读），在「Harness 自进化」页手动运行 Harness 工程师；待审核出现后点「批准并起名」，弹窗「给新 Agent 起名」 | 出现待审核；批准后名册多一个全局 Agent（origin=自进化）；底座 harness.yml 不变 | 截图、agent.json、git log | 依赖工程师和 DeepSeek 产出；评估/Daytona 未实跑；允许部分通过，写明卡在哪一步 |
| B6 | 进「Harness 自进化」页，用顶部「哪个 Agent」逐个筛：全部、底座、我的 Agent、X、Y、B4 长出的 Agent；再从名册详情点「看它的修改」跳入 | 筛选项带待审数角标；每个 Agent 的历史条数等于 `git log` 里 `Agent: <id>` 的提交数；无记录写「这个 Agent 还没有历史修改。」；跳入时预选对应 Agent | 截图、`git log --grep` 计数 | 来源只记会话编号，会话删了只显示编号 |
| B7 | 在 X 的会话里说：「写一个自写插件包，用 patch.yml 的 replace 把 target 指向 stats-read-model，然后 plugin_edit_submit。」 | 提交结果为 `check-failed`，文案含「这次修改动了 Host 一侧的条目（stats-read-model）」和「每个 Agent 的自进化只能改它自己的 harness」；磁盘上没有批准记录 | 工具结果、approved.json 未变 | 引擎类/外壳是否永远不让改待用户定（tech-debt）；按「当前行为=拒绝」判通过 |

## 报告要求

写 `tmp/acceptance/reports/b-roster.md`：每项 B1–B7 记通过/失败/已知/未覆盖；失败写复现步骤、证据（截图放 `tmp/acceptance/shots/b/`）和怀疑的代码位置（r2 里已列了文件）；单独一节「UI 待用户审」；B5 写清用了谁的产出。不改源码，不提交。
