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
- 桌面端不再提供手填地址和手填 SSH 隧道的表单，IPC `hosts.add` 去掉；`wss://` 域名的服务器暂时没有添加入口，等有人要用再加回连接码形式。主进程里按端点配对的内部入口保留。

## 5. 服务器的模型

### 5.1 协议

协议号不变，按 [种子 Agent §8](agent-core-seed-and-hand.md#8-协议新增) 的兼容规则加方法、加字段。

| 新增 | 内容 |
|---|---|
| `host.setModel` | 参数 `{ model: null \| { providerId, type, baseUrl, authScheme?, model, key } }`。`null` 是移除。返回 `{ restart: "scheduled" \| "manual" }` |
| `host.describe` 新增字段 | `capabilities.setModel: true`。没有这个字段的旧服务器，桌面端不显示「配置模型」 |

读当前模型不加方法：`host.describe` 已经返回 `models`、`defaultModel`、`role`，桌面端重连后本来就会重读（`hand-directory.ts`）。

`host.setModel` 的规则：

1. **只在空闲时接受。** 服务器上有任何进行中的 run、子 Agent、后台命令或手的工具调用，就返回可重试的 `CONFLICT` 错误，什么都不改。个数写在消息里：`HOST_BUSY: runs=N subagents=N background=N tools=N`（`HostError` 没有放附加数据的地方，协议号不变），两端都用 `parseHostBusyMessage` 读。另一次改模型还没完成时也返回可重试的 `CONFLICT`。
2. **先整体校验再写。** 用和启动时同一个 `readHostConfig` 校验新配置，不过就返回 `-32602`，消息 `Invalid model configuration: <原因>`，什么都不改。所以写进去的配置启动时不会因为格式出错。
3. **替换，不合并。** 写入后 `providers` 只剩这一个，`defaultModel` 指向它。旧 provider 的 key 从 `~/.actspace/env` 里删掉；移除时 `providers` 清空，服务器回到「手」。key 的变量名由服务器从 `providerId` 生成（`<ID 大写>_API_KEY`），客户端不能指定。命令行 `model add` 仍是合并语义，和这里共用校验与写入。
4. **key 只进 env 文件**（0600），不进 `host.json`、不进日志、不进 journal、不回给任何调用方。这个方法的参数不写进 RPC 日志。
5. **重启。** 回复发出 200 ms 后正常停机（和 `host stop` 共用一个停机入口），由 systemd 的 `Restart=always` 拉起来。服务器靠 `INVOCATION_ID` 环境变量判断自己是不是在 systemd 下：不是（开发时前台跑 `host serve`）就只写配置、不停机，返回 `restart: "manual"`。
6. **任何已配对的设备都能调用**，不加权限分级（配对码要登录服务器才拿得到）。这是第一个能经网络改服务器配置的方法，`admin.ts` 里「管理操作不走网络」的注释改成写明这个例外。

写配置的代码从 `actspace-agent model add`（`apps/cli/src/runtime-v2/seed-command.ts`）里抽出来，命令行和这个方法共用一份。Host 核心拿不到配置文件路径，所以由 `host-command.ts` 在启动时把这份写配置的实现交给 `bootstrapHost`。

### 5.2 Anthropic 的认证方式

`host.json` 的 provider 加可选字段 `authScheme: "bearer" | "x-api-key"`，只对 `anthropic-messages` 有效；有它就用它，没有就沿用现在的全局环境变量 `LLM_AUTH_SCHEME`，再没有就是 `x-api-key`。`actspace-agent model add` 加同名参数 `--auth-scheme`。

### 5.3 桌面端

- 新 IPC `hosts.setModel({ hostId, source })`，`source` 是三种之一：
  - `{ kind: "local", providerId, connectionId, model }`：主进程用 `getConnectionRuntimeConfig` 取协议、地址、key、认证方式，renderer 碰不到 key；
  - `{ kind: "manual", type, baseUrl, authScheme?, model, key }`：key 从 renderer 进主进程，和设置页填 key 一样；
  - `null`：移除。
- `host.setModel` 加进 `MAIN_ONLY_HOST_METHODS`，不能经 `hosts.call` 透传。
- `providerId`：本机复制时用本机连接的服务商 id；手动填时从 Base URL 的主机名生成（如 `api.deepseek.com` → `deepseek`）。

### 5.4 缺 key 时当「手」起来

`host.json` 里配了 provider，但它的 key 在环境变量和 `~/.actspace/env` 里都没有（例如旧的 `host.json` 留在服务器上、`env` 被清空）：

- `host serve` 启动时跳过这个 provider，往 stderr 写一行 `Warning: provider <id> skipped: <KEY_ENV> is not set; add it with "actspace-agent model add" or from the desktop.`，不退出。
- 默认模型所在的 provider 被跳过、还剩别的 provider 时，默认模型换成剩下第一个 provider 的第一个模型；一个都不剩就是「手」。
- 桌面端照常看到「手」和「配置模型」，配上就好。`host.setModel` 是替换语义，旧 provider 随之去掉。
- `host check`、`model add`、`host.setModel` 的校验仍按缺 key 报错，不跳过。
- `install.sh` 打印的 `Mode:` 按同样的规则算：provider 的 key 都不在就写 `hand`。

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

设置页「Agent 服务器」的服务器行。只在已连接、且服务器有 `capabilities.setModel` 时出现按钮。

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
- key 在服务器上只在 `~/.actspace/env`（0600）；桌面端本机复制时 key 只在主进程里。

## 8. 要改的地方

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
