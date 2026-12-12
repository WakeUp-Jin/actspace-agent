# 包 F：验收和收尾（步骤计划）

B–E 都做完、我核对过接口之后才开始。不跑 `git add/commit/stash/checkout`。

## 1. 全部检查

```bash
./scripts/ci.sh
pnpm check:docs
```

预期全部通过。失败的写清命令、失败的测试名和第一段报错，不自己改代码。

## 2. EV2 真机

EV2 是 ssh 别名（`43.142.183.224`，开着 4317）。先重新部署新版本：`pnpm deploy:dev:agent EV2`，记下输出的连接码。开发版桌面端用 `agent-desktop` skill 操作，截图存 `tmp/acceptance/server-agent-space/`。

EV2 要配了模型；没配的话在 设置 › Agent 服务器 的「模型」里配一个（问我要用哪个）。

| # | 做什么 | 看什么 |
| --- | --- | --- |
| 1 | 设置里添加 EV2（已有就跳过） | 名册里出现 EV2，头像是服务器图，带「服务器」，模型名对 |
| 2 | 新建 Space「服务器验收」，加 EV2 | 成员面板 EV2「在服务器上」；服务器上的会话列表里看不到这条成员会话 |
| 3 | 对协调 Agent 说「让 EV2 跑一下 `uname -a` 和 `df -h`，把结果告诉我」 | 协调 Agent 派活；EV2 标签里有它的工具调用和回复；协调 Agent 收到结果通知；统计里有 EV2 的用量 |
| 4 | 对协调 Agent 说「让 EV2 在服务器上写一个 report.md 写今天的日期，发回电脑」 | EV2 调 `send_file`；库里有 report.md，发送者 EV2 带「服务器」；文件内容对 |
| 5 | 本机 Space 工作目录放一个 `hello.txt`，对协调 Agent 说「把 hello.txt 发给 EV2，让它读出来」 | 协调 Agent 调 `send_file`；EV2 读到的内容对；服务器上文件在 `~/workspace/actspace-received/服务器验收/` |
| 6 | 让 EV2 在看板上建的任务里更新状态、给协调 Agent 发一条信 | 看板和动态里看得到 |
| 7 | Space 设置 › 成员，把 EV2 关成手；对协调 Agent 说「用 EV2 的工具看一下服务器的内存」 | 协调 Agent 的工具列表里有 EV2 的代理工具并能用；给 EV2 发信被拒，话和设计第 5.2 节一致；本机普通会话里看不到 EV2 的工具（设置里总开关关着时） |
| 8 | 打开开关，再派一次活 | 接着用原来那条服务器会话（记录里能看到上一次的内容） |
| 9 | EV2 跑一轮期间，在本机断开 EV2（设置里断开或停掉服务器上的服务再起来） | 成员显示「连不上」；连回来后补齐记录、协调 Agent 收到结果通知、没有重复的步骤 |
| 10 | 让 EV2 执行一个要审批的命令（成员权限改成「默认」） | 「等你决定」托盘里出现；批准后服务器上执行 |
| 11 | 新建会话页的 Agent 选择器选 EV2，发一句话 | 会话建在 EV2 上；「运行位置」菜单里没有「远端机器」 |
| 12 | 设置里移除 EV2 | 名册里没有 EV2；Space 里成员「服务器已移除」，只能移出 |

做完第 12 步，把 EV2 重新添加回来，恢复原状。

## 3. 收尾文档

1. 设计 [服务器上的 Agent 进 Space](../../../design-docs/多智能体协作/agent-space-服务器Agent.md)：状态行改成「已实现（日期），Electron 实机验收见 history」，实现时改了的事实写回对应节。
2. 专题 [README](../../../design-docs/多智能体协作/README.md) 两行的状态同步；demo 那一行写「实现验收后删除」。
3. `packages/server-agent/README.md`、`packages/space/README.md` 的包表和设计一致。
4. 写 history `docs/histories/2026-12/<日期>-<时间>-server-agent-space.md`：改了什么、验证结果、没验证的范围和遗留。
5. 遗留登记到 `docs/exec-plans/tech-debt-tracker.md`。
6. 删除本计划目录，去掉 `docs/exec-plans/README.md` 里对应的一行；`pnpm check:docs` 通过。

## 报告

第 1 节结果；第 2 节每一步通过或失败（失败附截图路径和现象）；第 3 节做了哪些。
