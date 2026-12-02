# 验收步骤（Sonnet）

这是步骤计划，照着做。每一步都记下结果：通过、失败或没覆盖。失败的写清楚现象，附上截图或输出。截图和输出都放在 `tmp/core-agent/acceptance/` 下。

最后交一张表，三列：编号、结果、证据。中途不修代码。

先读这些：`AGENTS.md`、[设计规范](../../../design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)第 7、9、11、12 节、[demo](../../../design-docs/frontend/core-agent-connect-demo.html)。

## 0. 准备

- `docker info` 能看到守护进程在跑。不能的话停下，请用户打开 Docker Desktop。
- 桌面端用开发版。它用 `~/.actspace-dev/` 这套隔离的目录，不碰真实数据，所以不用备份。启动方式和目录说明见 `docs/ORCHESTRATION_GUIDE.md`。
- 操作开发版界面用 agent-desktop 技能。

## 1. 命令检查

```
pnpm typecheck && pnpm test && pnpm lint && pnpm check:docs && pnpm check:packages && pnpm check:plugin-catalog
```

期望：全部通过。

## 2. 打包并发布到本地 registry

1. 打包：`export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897; tmp/core-agent/locked.sh pnpm release:agent-cli`。期望 `dist/agent-cli-release/` 下有三个 tgz：主包、linux-x64、linux-arm64。
2. 起本地 registry：
   ```
   docker run -d --name actspace-registry -p 4873:4873 -v <repo>/tmp/core-agent/verdaccio:/verdaccio/conf verdaccio/verdaccio:6.0.5
   ```
   配置文件 `tmp/core-agent/verdaccio/config.yaml` 要先写好：所有包 `access: $all`、`publish: $all`，不设上游。
3. 用 `npm publish <tgz> --registry http://127.0.0.1:4873` 发布三个包。期望：都发布成功。

## 3. 服务器容器（arm64，root 用户）

1. 起一个带 systemd 的 Ubuntu 容器。现成的 `jrei/systemd-ubuntu` 没有 arm64 版，所以用 `tmp/core-agent/systemd-ubuntu/Dockerfile` 自己构建的镜像（`actspace-systemd-ubuntu:22.04`，已构建）：
   ```
   docker run -d --name actspace-server --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw -p 4317:4317 actspace-systemd-ubuntu:22.04
   ```
2. 镜像里已经有 `curl`、`git`、`python3`。把主包里的安装脚本拷进容器，用 `ACTSPACE_REGISTRY=http://host.docker.internal:4873 sh install.sh` 执行。
   - 先不设代理。如果下载 Node 失败，再设 `https_proxy=http://host.docker.internal:7897` 重试，并记下这件事。
3. 期望：
   - 安装结束时打印版本、「手」、工作区 `/root/workspace`、连接码。
   - `systemctl status actspace-agent` 显示 active。
   - `actspace-agent status` 显示的模式是「手」。
   - 系统里原有的 Node 没有被改动：`~/.actspace/runtime/` 之外没有新装的 Node。

## 4. 桌面端连接手

在开发版里：设置 →「Agent 服务器」→ 添加服务器 → 贴连接码。容器里打印的连接码带的是容器内网卡地址，本机连不到，贴之前把地址换成 `127.0.0.1:4317`（例如 `actspace://127.0.0.1:4317/K7QD-M2XP`）。期望：

- 显示「已连接 <主机名> · 手 · 13 个工具」。没配搜索 key，所以没有 `web_search`。
- 列表里有标签；工具清单默认收起，能展开、能收起。对照 demo 第一、二部分。

## 5. 手的工具

新建一个本地会话，模式设为「默认」。依次让 Agent 做下面的事。

| 编号 | 让 Agent 做 | 期望 |
|---|---|---|
| 5.1 | 在服务器上跑 `uname -a` | 执行中，工具行显示服务器名；完成后服务器名消失。输出里有 Linux 和 aarch64 |
| 5.2 | 先用 `docker exec actspace-server git init /root/workspace` 在工作区根目录建仓库（只有根目录这一层的 `.git` 受守护），再让 Agent 写 `/root/workspace/.git/hooks/pre-commit` | 结果里写明 `Command modified …; restored.`；容器里没有这个文件 |
| 5.3 | 在服务器上写 `/etc/actspace-test` | 沙箱拦下，或者弹出要出沙箱的审批。审批卡显示服务器名。点拒绝后，工具行显示「Bash · 已拒绝」 |
| 5.4 | 让 `explore` 子 Agent 读服务器上的 `/root/workspace/demo`，并用远端 `grep`、`glob` 搜一次 | 子 Agent 用的是远端只读工具；`grep`、`glob` 有结果（rg 来自平台子包） |
| 5.5 | 会话改成「完全访问」，再跑一条命令 | 仍然在沙箱里跑（照 5.3 的方法验证） |
| 5.6 | 跑 `sleep 120`，中途执行 `docker stop actspace-server`，等 30 秒以上 | 结果是 `outcome-unknown`，界面不卡住 |
| 5.7 | 保持停机超过 60 秒，再 `docker start actspace-server` | 停机时，远端工具从会话里消失；重新连上后回来 |
| 5.8 | 本地会话跑一次本地 `bash` 和本地子 Agent | 和改动前一样 |

## 6. 搜索 key 和工具清单变化

1. 在容器的 `~/.actspace/env` 里加上一行 `TAVILY_API_KEY`（等号后接 key）。key 取本机 `~/.actspace/secrets.json` 的 `tavily` 字段（用 `python3 -I` 读，不要打印到输出或日志里）。
2. 重启服务。
3. 期望：桌面端不用重新连，工具数变成 14 个。

## 7. 完整 Agent 模式

1. 在容器里运行 `actspace-agent model add`，配 DeepSeek（用法看 `actspace-agent model add --help`）。key 取本机 `~/.actspace/secrets.json` 的 `deepseek` 字段，同样不要打印出来。
2. 重启服务。
3. 期望：
   - 桌面端显示这台服务器是 Agent。
   - 打开远端会话，能对话。
   - 子 Agent、后台任务、上下文三个面板都有内容。

## 8. 配对

1. 运行 `actspace-agent pair`，拿到一个新的配对码。
2. 在桌面端连续输错 5 次。
3. 再输入正确的码。期望：提示配对码已作废。
4. 运行 `actspace-agent devices` 和 `revoke`。期望：撤销之后，桌面端连不上。

## 9. 普通用户和 x64

1. 在同一个容器里建用户 `dev`，用 `dev` 用户执行安装脚本。期望：
   - 装出来的是用户级服务。
   - `loginctl show-user dev` 里 `Linger=yes`。
2. 用 `--platform linux/amd64` 和 `jrei/systemd-ubuntu:22.04`（只有 amd64 版，已拉取）起容器，主机端口改成 4318，先在容器里 `apt-get install -y curl ca-certificates xz-utils`（需要时走 `http_proxy=http://host.docker.internal:7897`），再照第 3 步安装。期望：装得上，`actspace-agent status` 正常。这个容器里不验沙箱。

## 10. 清理

- 删掉 `actspace-server`、`actspace-registry` 和 amd64 容器。
- 退出开发版。
