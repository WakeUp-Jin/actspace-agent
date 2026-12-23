# 种子 Agent 部署后直接可连、在桌面端配服务器的模型

部署命令打印出直接能用的连接码，连上之后在桌面端给服务器配模型、换模型、去掉模型，不用登录服务器改配置。

> 本文说明开发部署、连接码和桌面端下发模型的流程。角色和插件边界见[种子 Agent 与「手」](agent-core-seed-and-hand.md)，安装与服务管理见[Host 指南](agent-host-guide.md)。

## 1. 目标

1. 开发部署结束后，终端提供直连和 SSH 两种连接码。直连地址来自 SSH 配置，用户可按实际网络选择。
2. 连接后，在桌面端给服务器添加模型或更改默认聊天模型。可以复制本机连接中的一个模型，也可以手动填写。写入后立即生效。
3. 普通用户没开 linger 时，部署不要中途失败得莫名其妙：能自动开就开，开不了就打印那一条命令。

## 2. 范围

开发部署由用户在本机运行 `pnpm deploy:dev:agent <SSH 别名>`。桌面端提供连接、配对和模型设置，沿用本机 SSH 配置，无需在表单里填写 SSH 密码和私钥。手机端不提供这套下发界面。

服务器可保留多条连接、多个模型和不同用途的绑定。每次桌面下发只处理一个默认聊天模型，不预先试调模型验证密钥。

## 3. 部署命令打印的内容

`pnpm deploy:dev:agent <SSH 别名>` 输出示意。地址、别名和一次性配对码都从当前部署输出取得。

```text
ActSpace Agent 0.1.0 installed. Command: /home/ubuntu/.local/bin/actspace-agent
Mode: hand
Workspace: /home/ubuntu/workspace
Direct (TCP 4317 must be open):
  actspace://<address>:4317/<pairing-code>
SSH tunnel:
  actspace+ssh://<ssh-alias>:4317/<pairing-code>
Pairing code expires in 10 minutes and works once.

…
Warning: <address> looks like a public address, and the connection is plain ws:// (no encryption): …
```

| 项 | 做法 |
|---|---|
| 直连地址 | `dev-deploy.mjs` 用 `ssh -G <别名>` 取 `HostName`，通过 `ACTSPACE_PAIR_ADDRESS` 传给 `install.sh`，再交给 `pair --address`。该地址未必是公网地址 |
| SSH 隧道码 | `dev-deploy.mjs` 再传 `ACTSPACE_SSH_ALIAS=<别名>`，`install.sh` 调 `pair --ssh-alias`。没有这个变量（服务器上直接跑一行安装）时只打印直连码 |
| 配对码 | 两行共用一个配对码，用掉一个另一个就失效（配对码本来就只能用一次） |
| 端口 | `pair` 通过管理通道读取运行中服务的 `pair-endpoint`，取实际监听端口。SSH 隧道转发到服务器上的该端口 |
| `actspace-agent pair` | 新增 `--ssh-alias <别名>`；其余参数不变。直连码那一行之前的公网地址提醒（`publicAddressWarning`）保留 |

### 连接码新形式

SSH 码写作 `actspace+ssh://<SSH 配置别名>:<端口>/<配对码>`。配对码允许的别名匹配 `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`。开发部署脚本更严格，别名不能含点。

- `parseConnectionCode`（`packages/util/shared/src/host-protocol/pairing.ts`）返回值加 `kind: "direct" | "ssh"`；`formatConnectionCode` 能生成两种。
- 桌面端 `addByCode` 拿到 `ssh` 形式时生成 `{ kind: "ssh", alias, port }` 端点，其余配对流程不变；名称默认取别名。
- 手机端（`apps/web`）不能建 SSH 隧道，粘贴 SSH 码时报「手机端不能用 SSH 隧道连接码」。

### linger

`install.sh` 在普通用户、未开 linger 时：先试 `loginctl enable-linger`，再试 `sudo -n loginctl enable-linger`；都不行就打印下面三行然后退出，不半途写服务。

```text
Cannot enable linger for ubuntu.
Run on the server:  sudo loginctl enable-linger ubuntu
Then run again:     pnpm deploy:dev:agent <ssh-alias> --skip-build
```

最后一行只有经 `dev-deploy.mjs` 调用时才有（它传 `ACTSPACE_SSH_ALIAS`）；服务器上直接安装时写 `Then rerun the installer.`。

## 4. 粘贴连接码：内网地址

云服务器用户自己在服务器上跑安装时，打印出来的仍可能是内网地址。桌面端粘贴连接码后：

- 地址是内网地址时，地址标签变成警示色，后面写「内网」，下面多一个输入框「公网地址」，占位文字是码里的地址。
- 填了公网地址就用它连；**留空照样用码里的内网地址连**（局域网里的机器就是这种）。
- 内网地址：IPv4 的 `10/8`、`172.16/12`、`192.168/16`、`100.64/10`、`169.254/16`，IPv6 的 `fc00::/7`、`fe80::/10`。回环地址不算（本机测试用）。
- `addByCode` 加可选参数「改用的地址」，只替换主机部分，端口和配对码不变。
- SSH 码和公网地址的直连码不显示这一项。「公网地址」不能带端口、路径、空格。

## 4a. 在桌面端选连接方式

连接方式是桌面端这边的选择，不只由码决定（2026-12-09）。界面见[设置页规范 §9](../frontend/front-设置页规范.md#9-agent-服务器)。

| 连接方式 | 服务器要做什么 | 这台电脑要有什么 |
|---|---|---|
| 直连 | 放行 TCP 端口（默认 4317） | 不需要别的 |
| 走 SSH | 不用开端口 | 能用 SSH 配置里的别名登录这台服务器 |

- Windows 上走 SSH 时使用 Windows 系统目录里的 `System32\OpenSSH\ssh.exe`，沿用本机已有的 SSH 配置。macOS 和 Linux 继续使用 `/usr/bin/ssh`。直连不启动 SSH 客户端。没有安装客户端、指纹未核实和登录失败分别提示。
- 直连码也能走 SSH：`addByCode` 加可选参数 `sshAlias`。带了它就生成 `{ kind: "ssh", alias: sshAlias, port: 码里的端口 }` 端点，配对码用码里的，名称取别名，`address` 不看。SSH 码带了 `sshAlias` 时用它代替码里的别名。别名规则和 SSH 码一样，不合规就按连接码无效拒绝。
- 新 IPC `hosts.sshHosts()`，返回 `{ alias, hostName }[]`：读 `~/.ssh/config`（含它 `Include` 的文件，相对路径按 `~/.ssh/` 算，支持通配），取每个 `Host` 行里不带 `*`、`?`、`!` 且符合别名规则的名字，`hostName` 是这一段里的 `HostName`，没写就是 `null`；同名只留第一个；文件不存在或读不了返回空列表。只读文件，不执行 `ssh`，不把别的配置项交给 renderer。
- 直连停在「连上服务器」时，如果本机有可用的 SSH 主机，界面会切到「走 SSH」。用户点击「重试」后才再次连接。尚未使用且未过期的配对码可以沿用。
- 桌面端不再提供手填地址和手填 SSH 隧道的表单，IPC `hosts.add` 去掉；`wss://` 域名的服务器暂时没有添加入口，等有人要用再加回连接码形式。

## 5. 服务器的模型

服务器使用与本机相同的模型连接和用途绑定，见[实例模型](../架构优化/服务边界-V1-05-实例模型.md)。旧接口 `host.setModel` 已删除。下发新连接后无需重启服务。

### 5.1 协议

- 服务设置保存连接和用途绑定，服务自己的 `secrets.json` 保存密钥。[启动配置解析器](../../../packages/host/agent-host/src/config.ts)拒绝 `host.json` 中的 `providers` 和 `defaultModel`，即便传空数组也会失败。解析后内存里的 `providers: []` 是初始化值。
- 桌面桥 `hosts.setModel({ hostId, requestId, source })` 由主进程转给本机服务的 `modelConnections.applyRemote`（`packages/connections/connections/src/model-sources.ts`）。本机服务把 `source` 换成要下发的连接，再向目标服务调同名方法。
- 从本机桌面向已配对目标下发时，带上目标的配置版本 `expectedRevision`。本机服务不会暗中刷新版本并重试。收到版本冲突或写入失败提示后，先刷新目标配置。
- 写入后更新路由表。已准备的主请求保留原绑定，见[请求准备与重试](agent-llm-core-pi.md)。进度只有 `write` 一步。
- [连接目录](../../../packages/connections/connections/src/hand-directory.ts)检查目标是否支持 `modelConnections.create`，把结果写入 `canSetModel` 供设置页判断。
- 命令行 `actspace-agent model add` 与桌面下发共用[服务设置](../../../packages/settings/settings/src/models.ts)。CLI 可按连接 ID 更新或一次添加多个模型。仅当没有默认聊天绑定或指定 `--default` 时，把首个模型设为默认。

### 5.2 Anthropic 的认证方式

`actspace-agent model add` 的 `--auth-scheme` 仅适用于 `anthropic-messages`，可选 `x-api-key` 或 `bearer`。手动填写时由用户选择。复制本机连接时继承指定的认证方式，未配置时默认 `x-api-key`。设为自动识别时只传已有的识别结果。

### 5.3 桌面端

`hosts.setModel` 的 `source` 是三种之一：

- `{ kind: "local", providerId, connectionId, model }`：本机服务从自己的设置和 `secrets.json` 里取协议、地址、key 和认证方式。renderer 和 Electron 主进程都拿不到 key。
- `{ kind: "manual", type, baseUrl, authScheme?, model, key }`：key 从 renderer 经主进程转给本机服务，和设置页填 key 一样。
- `null` 清除目标的 `models.taskBindings.defaultChat`，保留已有连接、模型、凭据和其他用途绑定。

[本机服务](../../../packages/connections/connections/src/model-sources.ts)把可复制的连接转换为手动下发格式。[目标服务](../../../packages/llm/llm-service/src/host.ts)为每次手动下发生成 `remote-` 前缀的新连接 ID，并设置默认聊天模型。重复下发可能新增连接，见[技术债](../../exec-plans/tech-debt-tracker.md#服务边界-v1v3-遗留)。

### 5.4 没配模型时当「手」

服务可以在没有默认模型时启动。`host.describe` 按运行配置中的 `defaultModel` 判断角色。客户端应读取服务器报告的角色，不能按保存的连接数量推断。

### 5.5 本机哪些连接能复制

| 本机连接 | 处理 |
|---|---|
| 订阅登录的连接（没有 API key） | 不能选，写「订阅登录」 |
| 地址是 http，或主机是回环 / 内网地址 | 不能选，写「服务器连不到」 |
| 停用的连接 | 不列出 |
| 设了代理 | 能选，复制时不带代理 |
| 自定义上下文长度、思考档位、定价倍率、提示缓存方式 | 不带，服务器用内置默认 |
| Anthropic 认证方式 | 带过去（5.2）；本机还没识别出来时不带 |

## 6. 界面

已连接且支持下发时，服务器行显示「配置模型」或「更换模型」。编辑、确认移除和失败反馈由[设置页规范](../frontend/front-设置页规范.md#9-agent-服务器)维护。进度组件保留了旧流程的三个步骤。当前服务只报告 `write`，成功后无需等待重启或重连。

## 7. 凭据与传输

复制本机连接时，密钥由本机服务读取后发给目标服务。手动填写时，密钥经界面和主进程转交。本机代理设置不会随连接复制。默认 `ws://` 直连没有传输加密，不能在不可信网络上直接传送密钥。连接方式及凭据归属见[连接和凭证](../架构优化/服务边界-V2-02-连接和凭证.md)。

## 8. 维护入口

安装输出由[部署脚本](../../../scripts/dev-deploy.mjs)和[安装脚本](../../../scripts/agent-cli/install.sh)决定，解析与格式化见[连接码协议](../../../packages/util/shared/src/host-protocol/pairing.ts)。部署示例只展示格式，请替换地址和别名，并使用当次配对码。

## 9. 设计取舍

2026-12-07 至 12-09 的部署设计保留两种连接码，共用一次性配对码，便于用户按网络条件选直连或 SSH。内网地址允许在粘贴时替换，桌面端据此省去两套手填表单。开发部署沿用本机打包上传，安装脚本负责检查 linger。公开分发留待发布时决定。

最初随服务重启写入单一模型的方式已退役。现在可以在同一台服务器上换默认模型，同时保留其他连接。移除默认绑定也不会清除已下发的凭据。
