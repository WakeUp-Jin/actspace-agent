# D 自进化 V2/V3 + 自写插件（桌面道）

调查：[r4](../../../../tmp/acceptance/research/r4-self-evolution.md)（下称 r4，各项细节、磁盘路径、行号都在里面，这里不复述）。

## 前提

- 按 [00-setup.md](00-setup.md) 起隔离开发版（CDP 9229/9230），DeepSeek 已设默认；模式选 Agent（`plugin_edit_*`、`harness_inspect` 只在 Agent 模式可见）。
- `$H` = 隔离 `ACTSPACE_HOME`（`HR`=`$H/harness/repo`，`EVO`=`$H/harness/evolution`），先写好 `$H/AGENTS.md`（有内容）。
- 先做 D4 的 Docker 准备并让回放在后台跑，其余项并行做。

## 清单

| 编号 | 操作 | 预期 | 证据 | 已知遗留 |
|---|---|---|---|---|
| D1 | 让 Agent 用 `plugin_edit_start` 做只含上下文文本的包：只给 `read_file` 说明追加一句「V3验收请保留原始行号。」并提交。审批卡文本对比；批准；再发一轮 | 审批卡「追加文本 tool/read_file/description」，展开可看行 diff；批准后「已批准 · 空闲后生效」→「已生效」；下一轮上下文面板 read_file 说明后标「包名 · 追加」 | 审批卡与上下文面板截图；`HR/bundles/<包>/context/tool/read_file/description.md`（mode: append） | 摘要变「修改文本…等3个」不算失败 |
| D2 | `harness_inspect` 查 system/host/user-instructions，写 `mode: replace` 覆盖，批准后发一轮；再手改 `$H/AGENTS.md`，再发一轮。顺带：base 写错 | 覆盖生效时面板规则正文是覆盖文本且带标记；改文件后覆盖停用、新原文生效、标记消失；自进化页运行卡片出现「…内容已变…覆盖已停用，追加仍然有效」；base 写错/重复覆盖得 `check-failed` 并给当前默认文本 | 两轮面板与自进化页提醒截图 | 覆盖变短时「已用」负数（界面写「净减少」） |
| D3a | 覆盖 `prompt/session-title` 为「无论用户消息是什么，只输出 V3_TITLE_OVERRIDE」，批准后新建会话发一句 | 新会话标题为该口令；DeepSeek 单模型走主模型回退 | 会话列表截图、标题请求记录 | 无 |
| D3b | 覆盖 `message/tool-output/truncated-by-window`（保留 `{{totalChars}}{{windowChars}}{{shownChars}}`）。**先**经 IPC `modelConnections.updateModel` 把 deepseek-flash 窗口临时调成 20000、maxOutput 4096，新会话让 bash 输出超窗口；**验完还原窗口** | 会话 tool/result 含覆盖后的截断文本（窗口 32768 只触发工具自身截断，不算） | tool/result 文本、还原后的 settings 对比 | 无 |
| D4 | 自进化页检查：改动种类胶囊、详情标签「依据/评估/回放/改了什么」、「上下文改动·N 个文本条目」展开 diff、常驻「x / 8,000 字符」、运行卡片「常驻文本」与提醒（r4 D4）。**真实回放**：`open -a Docker`，轮询 `docker info` 到成功；python3≥3.12、`harbor` 0.20.0；在 `node:22-bookworm-slim` 容器内按当前源码重建 linux 命令行包（做法见 r4 D4），产物到 `artifacts/agent-cli-managed/linux-{arm64,x64}/`；联网先 export 代理。提速：`EVO/settings.json` 设 `evaluation.trialsPerTask=1`、`datasets` 指向只含一个小任务的目录（`{kind:"directory",path}`），评估位置「本机」。先在隔离目录造一个无附件的会话，再让 Harness 工程师提交一次带 `replay:[会话id]` 的被动修改 | 各 UI 项同 r4 D4；回放页「会话回放·N 个会话：x 个有改善，y 个没看出区别」，单会话有四种结论之一，轨迹路径带复制键；批准后 `HR` main 提交「评估」含回放结论。**可能超过 1 小时**，其余项并行做，最后回来收 | 各页截图；`EVO/eval/<修改名>/<编号>/replay/` 下 report、judge、trace；`git -C HR log main` | 12-03 真实回放没覆盖；无 Docker 时评估「未评估：评估环境缺：docker」且不回放，这是设计 |
| D5 | 先用 DeepSeek 造 3–5 个有摩擦会话（反复被拒的 bash、工具报错、重复纠正）；运行卡片「立即运行」跑完整一轮；批准一个、拒绝一个并填理由。复验 HV2：**01** 整轮不再因 `harness_stats` 含 `undefined` 失败，失败时卡片显示「原因：…」；**02** 候选评估不再报「Harness state already holds another selection」（须 Docker 真实候选评估，D4 跑通时一并看）；**04** 已决定行单行截断；**05** 详情标签是分段控件、改评估位置后重新检查环境、处理中修改不重复报错；**06** 历史来源显示会话标题（会话被删只显示编号）；03「未评估」原因一句中文 | 工程师会话「Harness 工程师 <时间>」可经 `⋯`›「查看上次运行的轨迹」只读打开；待审核三标签；批准显示「✓ 标题 · …生效」，5 秒内可「撤销」；拒绝后历史「你的理由：…」，`refs/archive/` 有归档；main 提交触发为「Harness 工程师」 | `EVO/runs/<编号>/overview.md`、`state.json`；`git -C HR for-each-ref refs/archive/`；HV2 各项截图 | 无 Docker 时「未评估」仍进待审核 |
| D6 | 让 Agent 按 `actspace-docs` 新建自写工具插件（算两个日期相差天数），提交；批准；用新工具。再让 Agent 修改该插件并**故意让构建失败**（如写入语法错误），批准 | 首次：「已批准 · 空闲后生效」→「已生效」，工具可调；设置›插件›「自写插件包」组显示等待空闲。第二次：卡片「未生效 · 加载失败」可展开错误，新会话仍用旧版工具 | 卡片与设置页截图；`$H/harness/state/approved.json` 回退记录；`HR/bundles/<包>/` | 打包版启动器/回退、「立即重启」自动重开窗口、设置页不自刷新：未覆盖 |
| D7 | 设置页：用带 `context/skills/<id>/SKILL.md` 的包看包行与 Skills 来源；审批卡：分别提交纯文本包与含 `.ts` 的包，各截一次，并打开右侧面板把主区变窄 | 包行灰字「改了 N 个文本条目」「带了 M 个 Skill」（0 不写）；Skill 来源「插件包 <包名>」；窄区一行不重叠；纯文本包不写「改内核插件 context-files」、展开无「没有隔离」句；含插件代码时照旧显示 | 四张截图 | 无 |
| D8 | 记录两个待用户拍板的决定现状（不验，只记录）：①提交信息/审阅摘要里的「上下文提醒：…」行（`plugin-manager/src/edits.ts:667`）现在会出现；②无 utility 时回放判定在 CLI/远端 Host 记「未能判定」，桌面端回退主模型 | 在报告里写出当前实际表现（有无该行、桌面端回放判定是否成功） | 一条提交信息节选、一条判定结果 | 两项均待用户决定 |

## 报告要求

写到 `tmp/acceptance/reports/d.md`，截图放 `tmp/acceptance/shots/d/`。

- 开头记 `git rev-parse HEAD`、`git status --short`。
- 每项：通过 / 失败 / 已知 / 未覆盖（写原因）。
- 失败写复现步骤、证据（截图、日志、磁盘文件）和怀疑的代码位置。
- 单独一节「UI 待用户审」，只记样式问题，不判失败。
- 不改源码、不提交、不贴密钥；卡住超过 20 分钟记「未覆盖」继续；其他项先出报告，D4 收完再补。结束时还原 D3b 改过的模型窗口，关开发版。
