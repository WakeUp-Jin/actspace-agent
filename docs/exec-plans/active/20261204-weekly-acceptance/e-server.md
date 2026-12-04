# E 服务器种子 Agent（EV2）

调查：[r5](../../../../tmp/acceptance/research/r5-seed-servers.md)（下称 r5；命令、行号、预期细节在里面）。服务器道，标「桌面道」的步骤要等桌面道空闲时在开发版里做。

## 前提

- ssh 别名 EV2（ubuntu@43.142.183.224）：干净，TCP 4317-4318 对公网开放，免密 sudo，linger 已开。EV（115.159.41.52）本包不用。
- 只动 EV2 的 `~/.actspace`、`~/workspace`、`~/actspace-dev` 和 `actspace-agent` 用户服务；不动别的目录。
- 本机联网（pnpm、打包、ssh/scp）先 `export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897`。
- DeepSeek key 只用脚本读 `~/.actspace-dev/secrets.json` 的 `deepseek` 键（`python3 -I`），经标准输入传给 ssh，不打印、不进命令行、不写日志。
- 桌面道用 [00-setup.md](00-setup.md) 的开发版。顺序：E1a → E1b → E2 → E3 → E4 → E5 → E6（E6 最后做，做完重装给 F、G 用）。

## 清单

| 编号 | 操作 | 预期 | 证据 | 已知遗留 |
|---|---|---|---|---|
| E1a | 先做 root 安装（EV2 此时还是干净的，4317 不会冲突）：`ssh EV2` 后 `sudo -i`，把 deploy 产物按 r5 E1 放到 `/root/actspace-dev` 再 `ACTSPACE_PACKAGE_DIR=/root/actspace-dev sh install.sh`（可先跑一次 `pnpm deploy:dev:agent EV2` 取包，再 `ssh EV2 'actspace-agent uninstall --purge'`）；看系统级 unit 与 `journalctl -u actspace-agent`；试完 `sudo /root/.actspace/actspace-agent uninstall --purge` | `/etc/systemd/system/actspace-agent.service` 存在并 active；工作区 `/root/workspace`；卸载后 unit 与 `/root/.actspace` 消失 | unit 文件、`systemctl status`、卸载后 `ls` | 此前没在真机上验过 root 安装 |
| E1b | `pnpm deploy:dev:agent EV2`（r5 E1；本机先打包，会清空 `~/actspace-dev`） | 安装成功，打印版本、`Mode: hand`、`Workspace: /home/ubuntu/workspace`、连接码；`systemctl --user is-active actspace-agent` 为 active；`loginctl show-user ubuntu -p Linger` 为 yes；unit 含 `Restart=always`、`RestartSec=3`；`ls ~/.actspace` 有 runtime、env（0600）、host.json | 安装输出（去掉连接码）、`systemctl --user cat actspace-agent`、`du -sh ~/.actspace/*` | 服务器缺 xz 时先 `sudo apt-get install -y xz-utils` 并记下 |
| E2 | `ssh EV2 '~/.local/bin/actspace-agent pair --address 43.142.183.224'` 取码（桌面道）：设置›Agent 服务器›添加服务器，粘贴连接码，不走 SSH 隧道 | 一次粘贴连上，显示「已连接 <主机名> · 手 · 13 个工具」；`pair` 输出含明文 ws 风险提醒；码 10 分钟有效、一次性（同一个码再用失败） | 桌面设置页截图、`pair` 输出（隐去码） | 明文 ws，仅测试；验完停服务或关端口 |
| E3 | 手模式，按 r5 E3 的改写表逐项做（桌面道，开发版新会话选该服务器，**不配模型**；Agent 用本机 DeepSeek）：5.1 `uname -a`（含 `Linux x86_64`）；5.2 `ssh EV2 'git init ~/workspace'` 后让 Agent 写 `.git/hooks/pre-commit`，结果含 `Command modified …; restored.` 且文件不存在；5.3 写 `/etc/actspace-test` 被沙箱拦或进审批（卡带服务器名，拒绝后「Bash · 已拒绝」）；5.4 explore 子 Agent 读 `~/workspace/demo`；5.5 会话「完全访问」远端仍按默认；5.6 `sleep 25` 与 `sleep 120` 中途 `kill -9` 服务，各看一次（等 30 秒以上），预期重连取回结果 / `outcome-unknown`，界面不卡；5.7 停服务 60 秒后远端工具从会话消失，`start` 后回来；5.8 本地 bash 与子 Agent 不受影响；6 往 `~/.actspace/env` 追加 `TAVILY_API_KEY`（取本机 `~/.actspace/secrets.json` 的 `tavily`，不打印）后 restart，工具数 13 → 14，验完删该行 | 与 r5 E3 表一致 | 每子项截图与 ssh 回读输出 | 5.5 确认框文案不准、5.3 若 `sandbox:false` 应写「这台服务器没有沙箱」 |
| E4 | 配模型：本地脚本读 key，`ssh EV2 'actspace-agent model add …--key-stdin --default --restart'`（flags 先 `model add --help` 核对，type/base-url 按 r5 E4）。桌面道：重连后标签变 Agent，新建会话「运行位置」选该服务器，对话；让它起 explore 子 Agent、跑 `sleep 60 &` 转后台任务、多轮看上下文面板；触发一次审批 | 标签变 Agent；流式输出、工具行、审批卡（在桌面端处理）正常；远端面板子 Agent、后台任务、上下文三个有内容；key 只在 `~/.actspace/env` 的 `DEEPSEEK_API_KEY`，`ps`/`host.json` 里没有 | 会话截图、`grep -c DEEPSEEK ~/.actspace/env`（只计数）、面板截图 | 上下文面板轮次/步数/压缩「—」；停止、后台输出全文、子 Agent 实时动态按钮隐藏 |
| E5 | `pair` 取新码，桌面端手动输同一个错码 5 次，再输正确码；之后正常配对一台设备，`actspace-agent devices` 取 id，`actspace-agent revoke <id>`（桌面道） | 5 次后正确码也失败；撤销后桌面端以 4003 断开，状态「设备授权已撤销」红点，不再自动重试；被撤销 token 再认证报 REVOKED | 桌面截图、`devices` 输出 | 失败提示仍是「配对码无效或已过期」；撤销后表单残留绿色「已连接」；桌面「移除」不撤销服务器设备且无确认框 |
| E6 | 最后做。升级：`pnpm deploy:dev:agent EV2 --skip-build` 重跑，检查版本、设备仍可连、`runtime/` 多一个 `node-*` 目录；卸载：`actspace-agent uninstall`，确认服务与命令链接没了、`~/.actspace` 在；再 `~/.actspace/actspace-agent uninstall --purge` 确认全清；最后重新安装并 enable，给 F、G 用 | 升级保留 host.json、env、数据；卸载/purge 行为同 r5 E6；重装成功可配对 | 每步 `systemctl`、`ls ~/.actspace` 输出 | upgrade 版本没变也重下 Node；uninstall 后 purge 需完整路径 |

## 已知遗留（r5 来源，tech-debt-tracker 已登记，碰到只记「已知」）

1. 设备被撤销后，添加服务器表单残留绿色「已连接」横幅。
2. 桌面「移除」不在服务器撤销设备，也无确认框。
3. 「完全权限」确认框文案没说远端仍按默认。
4. 配对码错 5 次作废后，提示仍是「无效或已过期」。
5. 远端会话上下文面板统计「—」，停止/后台输出全文/子 Agent 动态按钮隐藏。
6. `upgrade` 重复下载 Node；`uninstall` 后 `--purge` 要用完整路径。

## 报告要求

写到 `tmp/acceptance/reports/e.md`，截图放 `tmp/acceptance/shots/e/`。

- 每项结果：通过 / 失败 / 已知 / 未覆盖（写原因）。
- 失败写复现、证据、怀疑的代码位置；单独一节「UI 待用户审」。
- 不改源码、不提交、不贴密钥和连接码。
- E 全部完成后保持 EV2 服务在线并写明状态，清理（停服务、删 `~/.actspace/env` 的 key 行）由主会话在 F、G 之后决定。
