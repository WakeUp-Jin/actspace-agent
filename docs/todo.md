# 待办

## Harness 自进化 V3（上下文自进化）的验收（周六统一做）

分支 `actspace-agent-harness-self-improve-v3`（本地，未推送）。设计见 [V3-01](design-docs/自进化的方案设计/V3-01-上下文自进化-总览.md)、[V3-02](design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)、[V3-03](design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md)，验收步骤见 [执行计划](exec-plans/active/20261202-harness-self-improve-v3/h-acceptance.md)。第 1–16 项（自动检查、命令行真实模型、Docker 回放）已由 Sonnet/Codex 跑过；2026-12-03 Codex 又在开发版桌面端跑了第 17–20 项和第 10、11 项，除了自进化页的真实回放（当时 Docker 没开）都通过。结果在 worktree 的 `tmp/reports/v3-acceptance*.md`、`tmp/reports/v3-electron.md`，截图在 `tmp/v3-electron/`。下面是留给用户亲手看的。

- [ ] **桌面端实机。** 会话里让 Agent 给 `read_file` 的说明追加一句：审批卡写出「追加文本 tool/read_file/description」，展开是文本对比；批准后下一轮，上下文面板里这条说明标出包名和「追加」。
- [ ] **自进化页。** 待审核和历史里有改动种类胶囊；修改详情有上下文改动一组（展开是 diff）和单独的「回放」标签；运行卡片里有常驻用量和提醒。**先打开 Docker**：真实回放这次没跑到，要让工程师做一次带 `replay` 的被动修改，看回放标签里的三选一结论和轨迹。
- [ ] **审批卡的两处修正。** 右侧面板打开、主区变窄时这一行不再文字重叠；只带文本文件的包不再写「改内核插件 context-files」，展开区也没有「没有隔离」那句（有插件代码时照旧显示）。这是验收后主会话定的改法，觉得不对再改。
- [ ] **设置页。** 插件包行写出改了几个文本条目、带了几个 Skill；Skill 来源里有「包」。
- [ ] **覆盖过期。** 给 `~/.actspace/AGENTS.md` 写一个覆盖，生效后改这个文件，下一轮覆盖停用、原文生效，自进化页显示提醒。
- [ ] **命令行没覆盖的两处。** 新会话的标题请求用覆盖后的 `prompt/session-title`；工具输出超长时截断提示用覆盖后的文本。
- [ ] **两个待定的小决定。** Harness 仓库的提交信息里会带「上下文提醒：…」行，留还是去；没有 utility 模型时回放判定现在记「未能判定」，要不要改成用 default 模型判定。
- [ ] **验收后的收尾。** 写 history，删执行计划目录和 `exec-plans/README.md` 里那一行，删演示稿 `design-docs/frontend/harness-v3-context-demo.html`，提 PR。

## 种子 Agent 与「手」V1 剩下的验收（2026-12-02 晚上做）

V1 已经在 Docker arm64 容器和用户的 x64 云服务器（ssh 别名 `EV`）上验收通过，下面三项还没做。设计见 [种子 Agent 与「手」](design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)，验收步骤见 [执行计划](exec-plans/active/20261201-core-agent-seed-and-hand/acceptance.md)。

- [ ] **公网 IP 直连。** 在云安全组放行 TCP 4317（最好只放行自己的 IP），服务器上 `systemctl --user enable --now actspace-agent`，用 `actspace-agent pair --address <公网IP>` 生成连接码，桌面端直接粘贴连接，不走 SSH 转发。验完按需关掉端口或停服务。
- [ ] **发布到 npm。** 用户给出组织名，`! npm login` 登录一次；`ACTSPACE_NPM_SCOPE=@<组织> pnpm release:agent-cli` 打包后发布三个包，等 npmmirror 同步，在服务器上用文档里的一行命令安装，确认能装上并打印连接码。
- [ ] **验收后的收尾。** 上面两项都过了，删掉执行计划目录 `exec-plans/active/20261201-core-agent-seed-and-hand/` 和它在 `exec-plans/README.md` 的那一行，删掉连接 demo `design-docs/frontend/core-agent-connect-demo.html`，把设计规范的状态改成已发布。
