# F 持久化稳定性

调查：[r5](../../../../tmp/acceptance/research/r5-seed-servers.md)「稳定性 F1–F6」与「可采样的指标」两节（下称 r5）；F7 参考 [r7](../../../../tmp/acceptance/research/r7-dev-harness.md) 第 4 节。服务器道做 F1–F4，桌面道做 F4–F7 里要桌面端的部分。

## 前提

- EV2 已按 [e-server.md](e-server.md) 装好并配了 DeepSeek（E6 之后重装的那份）；桌面端按 [00-setup.md](00-setup.md)。
- EV（115.159.41.52）没开放端口：桌面端用 `ssh -L 4317:127.0.0.1:4317 EV` 连，设置里地址写 `127.0.0.1:4317`。EV 只动 `~/.actspace`、`~/workspace`、`actspace-agent` 用户服务；**不碰 `~/projects`，不重启机器**。EV2 可以重启。
- 联网命令先 export 代理（同 e-server）。DeepSeek key 经脚本从 `~/.actspace-dev/secrets.json` 的 `deepseek` 读出，走标准输入，不打印。
- 先做 F1 开长跑，它会跑一整夜，其余项在 EV2 上并行做。

## 清单

| 编号 | 操作 | 预期 | 证据 | 已知遗留 |
|---|---|---|---|---|
| F1 | EV 长跑：`pnpm deploy:dev:agent EV`，配 DeepSeek key，`pair`，桌面端经 ssh -L 连。开一个长多步任务（如「逐个读 `~/workspace` 里的文件写摘要，再做二次整理」）加一个周期性活动（每隔几分钟让 Agent 跑一次命令并汇报）。写采样脚本 `tmp/acceptance/stability/sample.sh`，每 5 分钟追加一行 CSV：时间、MainPID、`ps -o rss`、`systemctl --user show -p MemoryCurrent,NRestarts`、`du -sk ~/.actspace` 及会话目录各 journal 大小（先 `find ~/.actspace -maxdepth 3` 找路径）、`journalctl --user -u actspace-agent -p err --since '5 min ago'` 的行数；脚本放 EV 的 `~/workspace/` 下，用 nohup 后台跑，CSV 也写在那里。主会话决定何时结束 | RSS 不随会话变长持续线性增长（perf-memory 约定）；NRestarts 为 0；无持续报错；journal 体积增长与消息量成正比；桌面端重连后仍能看到任务进度 | CSV 与由它画的趋势（文字描述即可）、`journalctl` 错误节选 | 无现成服务器采样脚本，自写 |
| F2 | EV2：发一个长任务（`sleep 120` 的 bash），`systemctl --user show -p MainPID` 取 pid 后 `kill -9`；计时 | 约 3 秒内新 PID（`Restart=always`，`RestartSec=3`），新 epoch，桌面端自动重连；被打断的那一轮在界面与会话文件里的标记（中断/排队暂停）如实记录；手模式下进行中的 `hand.call` 在服务被杀后是否有结果：r5 标「未核实」，请查清并写明（`outcome-unknown` 还是取回结果） | 前后 PID 与时间戳、会话 journal 末尾几行、桌面截图 | Loop 内存不恢复、已有队列保持暂停（设计如此） |
| F3 | EV2：`sudo reboot`，不登录等待，`ssh` 回来后查 `systemctl --user is-active actspace-agent`、`loginctl show-user ubuntu -p Linger`；桌面端观察重连 | 服务靠 linger 自起，桌面端退避重连成功，旧会话可继续 | 开机后服务状态、重连用时（秒）、桌面截图 | 无 |
| F4 | 桌面端连 EV2，会话里有进行中的输出：阻断连接约 30 秒：EV2 用 `sudo iptables -I INPUT -p tcp --dport 4317 -j DROP` 再 `-D` 删除；EV 隧道场景直接 kill ssh -L 进程再重建。计时桌面端发现断线与重连用时（1s,2s,4s…封顶 30s） | 重连后重新 observe 拿快照；对比重连前后消息：无丢失、无重复（比较消息条数与事件 cursor；同一 `submissionId` 不产生第二个任务）；断线期间发送/停止/审批禁用，草稿保留；`iptables` 规则务必删除并确认 | 前后消息条数、cursor 记录、`iptables -S` 前后输出 | 半开连接最多靠 20 秒 ping 发现 |
| F5 | EV2：开一个长任务，关闭桌面端应用，等服务器任务完成（看 journal 与会话目录体积），再开桌面端（桌面道） | 任务不被取消；重开后会话追上、消息完整；若有审批在等待则仍待审批 | 关前关后消息对比截图、journal 时间线 | 无 |
| F6 | 桌面端与手机网页（同 e-server 起的 `deploy:dev:web EV2`，Playwright 390×844，各配对一次）打开同一个会话：一端发消息，看另一端；一端批准审批，看另一端卡片；一端点停止 | 无预设期望，如实记录两端的运行状态、消息、审批、停止是否实时同步，以及谁先处理谁生效、对方显示什么 | 两端并排截图与结论表 | 这是新增验证，没有既有期望（r6 K 项） |
| F7 | 本机开发版（隔离目录）：新建 Space，协调者与成员循环对话数十轮（脚本经 CDP 发消息）。同时 `node scripts/diagnostics/heap-monitor/monitor.mjs tmp/acceptance/heap/run1` 记录（0.5s），并开设置›系统›「资源占用」窗口，每 10 轮截图与读一次快照 | 各进程内存不随轮数持续增长，主线程延迟无明显恶化；跑完用 `analyze.mjs` 分析 | heap-monitor 输出目录、资源占用截图、轮数与内存对照表 | 退出若卡约 35 秒，是已修过的问题，复现就记 |

## 收尾（由主会话决定时机，执行者只在被告知后做）

- EV2：`systemctl --user disable --now actspace-agent actspace-web-dev`，删 `~/.actspace/env` 中的 key 行，确认 iptables 无残留规则。
- EV：长跑结束后停服务，删 key 行，保留采样 CSV 先拉回本机 `tmp/acceptance/stability/`。

## 报告要求

写到 `tmp/acceptance/reports/f.md`，截图放 `tmp/acceptance/shots/f/`。

- 每项结果：通过 / 失败 / 已知 / 未覆盖（写原因）。
- 失败写复现、证据、怀疑的代码位置；单独一节「UI 待用户审」；F1 另附趋势结论。
- 不改源码、不提交、不贴密钥；卡住超过 20 分钟记「未覆盖」继续。
