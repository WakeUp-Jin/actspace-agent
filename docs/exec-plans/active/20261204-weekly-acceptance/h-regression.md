# 包 H：回归与兼容 H1–H2

## 前提

- H1 在包 0 的隔离环境里跑（不在 Space、不属于任何 Agent 的普通会话，用「新建会话」里的「普通会话/底座」）。
- H2 最后跑，需要先关掉 H1 用的 Electron（`00-setup.md` S9 的关法），再用真实数据副本重启。
- 先读 `tmp/acceptance/research/r7-dev-harness.md` §6（真实数据副本的做法和坑）、§4（重启）。H1 各项的细节按产品常识操作，不读其他调研。
- 已知遗留见 `docs/exec-plans/tech-debt-tracker.md`，碰到只记「已知」。

## H1 普通会话回归

| 编号 | 操作 | 预期 | 证据（截图/磁盘文件/日志） | 已知遗留 |
|---|---|---|---|---|
| H1.1 | 新建普通会话，发「用三句话介绍你自己」 | 流式输出，结束后有用量胶囊；`sessions/<id>/journal.jsonl` 有记录 | 截图、journal | |
| H1.2 | 让它用 `agent` 工具起一个同步子智能体读仓库根的 README，再起一个 `background:true` 的后台子智能体 | 同步的返回结果；后台的出现在后台任务面板并完成；子 Agent 面板有轨迹 | 截图 | |
| H1.3 | 让它用 bash 后台跑 `sleep 20; echo done`，用 task_list / task_output 查看，再 task_stop 另起一个 | 后台任务面板显示运行/完成/停止状态 | 截图 | |
| H1.4 | 聊几轮后手动触发压缩 | 出现压缩时间线条目，之后能继续对话，上下文用量下降 | 截图 | |
| H1.5 | 侧边对话：在会话里开「侧边对话」问一个相关问题 | 侧边对话能回答，主会话不被打断 | 截图 | |
| H1.6 | 编辑重发：改一条较早的用户消息后重发 | 原地编辑，后面的记录回退，新回复出现 | 截图、journal | |
| H1.7 | 权限「默认」下让它写一个文件到工作区、跑一条需批准的命令 | 出现审批卡，批准后继续，拒绝后能收到拒绝 | 截图 | |
| H1.8 | 打开右栏「上下文」面板 | 能展开，数值和请求记录合理，无报错 | 截图 | |

## H2 真实数据副本兼容

| 编号 | 操作 | 预期 | 证据（截图/磁盘文件/日志） | 已知遗留 |
|---|---|---|---|---|
| H2.1 | 确认无应用在写 `~/.actspace`。`cp -cR ~/.actspace $ACC/realcopy-home`（只读源）；`mkdir $ACC/realcopy-desktop`（空）。**启动前**把副本 `workspaces.json` 里每个 `items[].path` 改成 `$ACC/workspace` 下的新建子目录（改副本，不是原件）；把副本 `secrets.json` 换成只有 `deepseek` 的版本（用包 0 脚本的做法，不打印）；记录会话数、`harness/repo` 的 `git log --oneline \| head -3` | 副本里没有任何指向真实项目的路径；secrets 只剩 deepseek | `jq '.items[].path'` 输出（路径可打印）、会话数 | 副本含全部密钥，H2 全部做完立刻删 |
| H2.2 | 用 `ACTSPACE_HOME=$ACC/realcopy-home`、`ACTSPACE_DESKTOP_DATA_DIR=$ACC/realcopy-desktop`，`ACTSPACE_WORKSPACE_ROOT` 指向新建临时目录，按 `00-setup.md` S5 的方式只重启 Electron（去掉代理变量），日志里确认是副本目录 | 启动无错误对话框；日志无 migration 失败 | `$ACC/electron.log` 片段 | 旧附件路径指向旧桌面端目录（已知） |
| H2.3 | 左栏会话数对比 H2.1 记录；打开最旧一条和最大一条老会话；只发只读提示词，如「列出你看到的工作目录名字」 | 数量一致；老轨迹正常显示；能回复 | 截图 | |
| H2.4 | 看 Agent 名册里是否迁移出「我的 Agent」，查 `harness/agent-migration.json`；打开「Harness 自进化」页看历史；用「看它的修改」跳转 | 迁移 status 为 done 或 none 且与副本里旧 harness 是否非空一致；自进化历史可读，无空白或报错 | 截图、marker | 旧评估结果原因是原始 JSON（已知） |
| H2.5 | 设置各页逐页点开（含 模型、来源账号、外观、系统/资源占用、扩展/插件），看右栏统计/上下文 | 每页能打开，无报错条和白屏；控制台无未捕获异常（`page.on('pageerror')` 收集） | 逐页截图 | |
| H2.6 | 收尾：关 Electron，`rm -rf $ACC/realcopy-home $ACC/realcopy-desktop`，确认删掉；报告里不得保留里面的任何内容 | 目录不存在 | `ls` 输出 | |

## 报告要求

写 `tmp/acceptance/reports/h-regression.md`：每项 H1.1–H1.8、H2.1–H2.6 记通过/失败/已知/未覆盖；失败写复现步骤、证据（截图放 `tmp/acceptance/shots/h/`）、怀疑的代码位置；单独一节「UI 待用户审」放纯样式问题；H2 只写数量、状态和路径是否安全，不写真实会话内容和密钥。不改源码，不提交。
