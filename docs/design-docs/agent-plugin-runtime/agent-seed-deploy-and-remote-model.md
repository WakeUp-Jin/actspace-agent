# 种子 Agent 部署后直接可连、在桌面端配服务器的模型

部署命令打印出直接能用的连接码，连上之后在桌面端给服务器配模型、换模型、去掉模型，不用登录服务器改配置。

> 状态：**已实现**（2026-12-07），EV2 实机验收通过。概念、界面方向和第 9 节的决定都已和用户确认。上游设计见 [种子 Agent 与「手」](agent-core-seed-and-hand.md)。

## 1. 目标

1. 部署命令跑完，终端里打印的连接码粘到桌面端就能连上：直连码带公网地址，另给一行 SSH 隧道码。
2. 连上之后，在桌面端「Agent 服务器」这一行配服务器的模型：从本机已配好的模型里选一个复制过去，或者手动填。也能更换、移除。服务器自己重启，桌面端自己重连。
3. 普通用户没开 linger 时，部署不要中途失败得莫名其妙：能自动开就开，开不了就打印那一条命令。

## 2. 不做

- 桌面端不替用户 SSH 登录、上传、安装。部署仍由用户在自己电脑上跑 `pnpm deploy:dev:agent <别名>`，以后发布了就是服务器上一行 `curl … | sh`。
- 这一版不公开发布安装包（npm 账号暂时用不了）；以后优先 npm + npmmirror，GitHub Releases 作海外备用。
- 服务器只配**一个**模型。不做多模型、不做模型用途。
- 不在写入前替用户试调一次模型来验 key。
- 连接加密留到 V4。
- 手机端不做配模型的界面。

## 3. 部署命令打印的内容

`pnpm deploy:dev:agent EV` 装完后打印：

```text
ActSpace Agent 0.1.0 installed. Command: /home/ubuntu/.local/bin/actspace-agent
Mode: hand
Workspace: /home/ubuntu/workspace
Direct (TCP 4317 must be open):
  actspace://115.159.41.52:4317/K7QD-M2XP
SSH tunnel:
  actspace+ssh://EV:4317/K7QD-M2XP
Pairing code expires in 10 minutes and works once.

In the ActSpace desktop app add a server and paste it, or type the address 115.159.41.52:4317 and the pairing code K7QD-M2XP.
Warning: 115.159.41.52 looks like a public address, and the connection is plain ws:// (no encryption): …
```

| 项 | 做法 |
|---|---|
| 公网地址 | `dev-deploy.mjs` 用 `ssh -G <别名>` 取 `HostName`（部署网页端时已经这么做），作为环境变量 `ACTSPACE_PAIR_ADDRESS` 传给 `install.sh`，`install.sh` 调 `pair --address` |
| SSH 隧道码 | `dev-deploy.mjs` 再传 `ACTSPACE_SSH_ALIAS=<别名>`，`install.sh` 调 `pair --ssh-alias`。没有这个变量（服务器上直接跑一行安装）时只打印直连码 |
| 配对码 | 两行共用一个配对码，用掉一个另一个就失效（配对码本来就只能用一次） |
| 端口 | 取 `host.json` 的监听端口；SSH 隧道码里的端口是服务器上的端口，桌面端隧道转发到它 |
| `actspace-agent pair` | 新增 `--ssh-alias <别名>`；其余参数不变。直连码那一行之前的公网地址提醒（`publicAddressWarning`）保留 |

### 连接码新形式

`actspace+ssh://<SSH 配置别名>:<端口>/<配对码>`。别名的规则沿用桌面端 SSH 隧道表单的校验（`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`）。

- `parseConnectionCode`（`packages/util/shared/src/host-protocol/pairing.ts`）返回值加 `kind: "direct" | "ssh"`；`formatConnectionCode` 能生成两种。
- 桌面端 `addByCode` 拿到 `ssh` 形式时生成 `{ kind: "ssh", alias, port }` 端点，其余配对流程不变；名称默认取别名。
- 手机端（`apps/web`）不能建 SSH 隧道，粘贴 SSH 码时报「手机端不能用 SSH 隧道连接码」。

### linger

`install.sh` 在普通用户、未开 linger 时：先试 `loginctl enable-linger`，再试 `sudo -n loginctl enable-linger`；都不行就打印下面三行然后退出，不半途写服务。

```text
Cannot enable linger for ubuntu.
Run on the server:  sudo loginctl enable-linger ubuntu
Then run again:     pnpm deploy:dev:agent EV2 --skip-build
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
- 直连停在「连上服务器」这一步失败时，界面自动把连接方式切到「走 SSH」，用同一个连接码重试：没连上的配对码没有被用掉。
- 桌面端不再提供手填地址和手填 SSH 隧道的表单，IPC `hosts.add` 去掉；`wss://` 域名的服务器暂时没有添加入口，等有人要用再加回连接码形式。

## 5. 服务器的模型

2026-12-07 上线时的做法是 `host.setModel`：把模型写进服务器的 `host.json` 和 `~/.actspace/env`，然后重启服务。这一套已经随服务边界（2026-12-13，#153）删除，下面写的是现在的做法。改动的来由见[服务边界 V1-05 实例模型](../架构优化/服务边界-V1-05-实例模型.md)第 4.3 节，命令行写法见 [Host 指南](agent-host-guide.md)。

### 5.1 协议

- 服务器上的模型和桌面一样是模型连接：配置在服务的设置里，key 在服务的 `secrets.json` 里。新装服务器的 `host.json` 里 `providers` 是空数组，也不再有 `~/.actspace/env`。
- 桌面桥 `hosts.setModel({ hostId, requestId, source })` 由主进程转给本机服务的 `modelConnections.applyRemote`（`packages/connections/connections/src/model-sources.ts`）。本机服务把 `source` 换成要下发的连接，再向目标服务调同名方法。
- 只有本机桌面能向已配对的目标提交，请求带目标服务的配置版本。目标配置已经变了时报「目标配置已更新，请刷新后重试。」，不自动重发。
- 写入后立刻生效，服务器不重启。进度只有 `write` 一步。
- 「配置模型」按钮出现的条件是目标服务支持 `modelConnections.create`（`canSetModel`，`packages/connections/connections/src/hand-directory.ts`），不再看 `capabilities.setModel`。
- 命令行 `actspace-agent model add` 写的是同一份模型连接和密钥文件，结果和桌面下发一样。

### 5.2 Anthropic 的认证方式

`actspace-agent model add` 有 `--auth-scheme`，只用于 `anthropic-messages`，可选 `x-api-key` 或 `bearer`。桌面下发本机连接时把认证方式带过去：本机连接设的是自动识别时带识别出的结果，没有时用 `x-api-key`。手动填时由用户选。

### 5.3 桌面端

`hosts.setModel` 的 `source` 是三种之一：

- `{ kind: "local", providerId, connectionId, model }`：本机服务从自己的设置和 `secrets.json` 里取协议、地址、key 和认证方式。renderer 和 Electron 主进程都拿不到 key。
- `{ kind: "manual", type, baseUrl, authScheme?, model, key }`：key 从 renderer 经主进程转给本机服务，和设置页填 key 一样。
- `null`：移除。

下发的连接在服务器上叫什么、重复下发会不会留下重复连接，现在还有问题，登记在[技术债](../../exec-plans/tech-debt-tracker.md#服务边界-v1v3-遗留)的「模型连接」一行。

### 5.4 没配模型时当「手」

服务器没有任何模型连接时照常启动，只能当「手」。桌面端照常看到「手」和「配置模型」，配上就好。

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

设置页「Agent 服务器」的服务器行。只在已连接、且服务器支持配置模型（5.1）时出现按钮。

下面「进行中」的三步和失败表是按重启流程设计的界面，代码还在（`HostModelSteps.tsx`）。现在协议只有「写入配置」一步，写入成功三步一起显示完成；「重启服务」「重新连接」两步、「重启中」状态，以及失败表里「服务器上有任务在运行」「60 秒内没重新连上」「服务器不在 systemd 下」三行对应的情况，服务已经不会再报。这部分界面还没清理，登记在技术债。

| 地方 | 样子 |
|---|---|
| 行上的按钮 | 手：「配置模型」；Agent：「更换模型」。放在「移除」前面。重启中禁用 |
| 编辑区 | 点按钮在这一行下面展开（再点收起），浅底圆角块。顶部分段「用本机的」「手动填」 |
| 用本机的 | 本机连接列表，单选：服务商图标、名字、接口类型，右侧模型下拉（只有一个模型时直接显示模型名）。默认选中本机的默认模型所在连接。不能复制的行置灰，右侧写原因（5.5）。窄宽时下拉换到第二行 |
| 手动填 | 接口（OpenAI 兼容 / OpenAI Responses / Anthropic）、模型、Base URL、API Key（密码框）。接口选 Anthropic 时多一个「认证方式」（x-api-key / Bearer）。四项填齐才能应用 |
| 底部 | 「应用」（已有模型时写「更换」）、「取消」；已有模型时右侧「移除模型」 |
| 进行中 | 编辑区换成三步：写入配置 → 重启服务 → 重新连接，每步完成 / 进行 / 失败和耗时，沿用配对进度的样子。行上的状态点变黄，状态文字写「重启中」 |
| 完成 | 编辑区收起；行的标签从「手」变「Agent」，副行显示模型名（来自重读的 `host.describe`） |
| 移除 | 点「移除模型」，编辑区里出红色确认条：「移除 deepseek-chat，EV 回到「手」」，按钮「取消」「移除」。移除也走三步 |

失败的写法（按钮都在三步下面）：

| 情况 | 停在哪一步 | 文字 | 按钮 |
|---|---|---|---|
| 服务器上有任务在运行 | 写入配置 | 服务器上有任务在运行，空闲后再试。 | 重试、返回修改 |
| 配置没通过服务器校验 | 写入配置 | 服务器拒绝了这个配置：〈原因〉 | 返回修改 |
| 60 秒内没重新连上 | 重新连接 | 服务器没有重新连上。 | 重新连接 |
| 服务器不在 systemd 下 | 重启服务 | 配置已写入，需要在服务器上手动重启。 | 完成 |
| 其他（另一次修改进行中、服务器未就绪、没收到回复、没连接） | 写入配置 | 见[设置页规范](../frontend/front-设置页规范.md) §9 | 重试、返回修改 |

界面不做「服务重启失败，已恢复原来的配置」：写之前已经按启动时的规则整体校验过，不存在「写进去了但起不来要回退」这一步。

## 7. 安全

- 直连是明文 `ws://`，复制过去的 key 会明文经过网络。配对码和设备凭据本来也明文经过，截获的人本来就能操作这台服务器，所以没有让情况更糟；服务器在公网时，用安全组只放行自己的 IP 或者走 SSH 隧道码。加密见 V4。
- key 在服务器上只在服务的 `secrets.json`（`0600`）里；桌面端本机复制时 key 由本机服务读出后直接发给目标服务，不经过 renderer 和 Electron 主进程。

## 8. 要改的地方

这张表是 2026-12-07 实现时的清单。服务边界之后，连接管理和配对从 `apps/desktop` 主进程搬到了服务里的连接插件（`packages/connections/`），表里的 `host.setModel`、`capabilities.setModel` 已删除（见第 5 节）。

| 地方 | 改什么 |
|---|---|
| `scripts/dev-deploy.mjs` 与测试 | 取 `HostName`，传 `ACTSPACE_PAIR_ADDRESS`、`ACTSPACE_SSH_ALIAS` |
| `scripts/agent-cli/install.sh` | linger（第 3 节）、按环境变量给 `pair` 加参数 |
| `apps/cli` `pair` / `model add` / `host serve` | `--ssh-alias`、`--auth-scheme`；写模型配置抽成共用函数，交给 `bootstrapHost` |
| `packages/util/shared` host-protocol | 连接码两种形式、`host.setModel`、`capabilities.setModel` |
| `packages/host/agent-host` | `host.setModel`（空闲判断、校验、写入、重启）、provider 的 `authScheme`、参数不进日志 |
| 模型层（`llm-adapter.ts`） | 按 provider 取 `authScheme` |
| `apps/desktop` main | `addByCode` 的 SSH 码、改用地址和 `sshAlias`；`hosts.sshHosts`；`hosts.setModel` IPC、可复制判断 |
| `apps/desktop` renderer | 添加服务器的两步（命令、连接码、连接方式、「公网地址」）；服务器行的「配置模型 / 更换模型」编辑区 |
| `apps/web` | SSH 码的报错 |
| 文档 | [种子 Agent](agent-core-seed-and-hand.md) §8、§9、§11；[Host 指南](agent-host-guide.md)「配对与管理」「停机」；[设置页规范](../frontend/front-设置页规范.md) §9 |

## 9. 决定记录（2026-12-07）

1. 桌面端不做 SSH 部署，不填 SSH 密码或密钥；部署靠一条命令，打印出能直接用的连接码。
2. 暂不公开发布；部署用本机打包上传。以后 npm + npmmirror 优先，GitHub Releases 备用，不用自己的服务器扛下载流量。
3. 直连码和 SSH 隧道码都打印，共用一个配对码；SSH 隧道码是新的 `actspace+ssh://` 形式。
4. 内网地址在粘贴时提示并可改；留空照样连。
5. 连上之后在桌面端配模型：用本机的（选一个）或手动填；更换、移除；服务器只有一个模型。
6. 直连明文传 key，接受，加密留到 V4。
7. 服务器有任务在跑时拒绝改模型，不等、不强停。
8. 任何已配对设备都能改模型，不加权限分级；界面只做在桌面端。
9. 订阅登录、http 或本机 / 内网地址的连接不能复制；代理、上下文、思考档位、定价倍率不带；Anthropic 认证方式通过 provider 的 `authScheme` 带过去。
10. 不在 systemd 下运行时只写配置、提示手动重启。
11. linger 先自动开，开不了打印命令后退出。
12. 配了 provider 却缺 key 时，服务器跳过它照常启动（没剩模型就是「手」），不再反复崩溃（EV2 实机验收发现，用户选甲）。
13. 添加服务器的界面重新设计成两步：先给出要运行的命令，再粘贴连接码（用户 2026-12-09 选 demo 甲）。开发阶段命令是本机的 `pnpm deploy:dev:agent <别名>`；发布后换成服务器上的一行安装命令。
14. 连接方式在桌面端选：直连（要开端口）或走 SSH（不用开端口），粘完码就能选，直连连不上时自动切到走 SSH。两种码都保留（用户：「SSH 也可以有，比如人家并不想开那个端口」）。
15. 去掉「手动填写地址」「通过 SSH 隧道」两张手填表单和工具清单下面的脚注。
