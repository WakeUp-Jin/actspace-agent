# 独立 Agent Host

Host 在服务器持有 Session、任务、审批及 Provider 凭据。Desktop Main 通过 WSS 或系统 SSH 隧道连接；网络断开不取消任务。浏览器 / PWA 客户端 `apps/web` 已实现：手机和电脑浏览器经 WebSocket `/rpc` 连接同一台 Host，可由 Host 的 `webRoot` 同源托管，设计见 [front-web-pwa客户端规范](../frontend/front-web-pwa客户端规范.md)，开发与托管流程见 [apps/web/README.md](../../../apps/web/README.md)。验证边界：自动化、真实进程测试，以及本机夹具（隔离 Host、隔离 sshd、合成 Provider）上的 Computer Use 走查已通过；真实云部署、systemd 安装、外部 Provider、新旧 Harness 升级后的恢复没有验证。

## 启动

Linux x64 / arm64（glibc，需 systemd）使用安装脚本。发布包名默认是 `@actspace/agent-cli`，正式发布时以实际组织名替换；尚未发布时不能从公共 registry 安装。

```sh
curl -fsSL https://registry.npmmirror.com/@actspace/agent-cli/latest/files/scripts/install.sh | sh
```

脚本先从 `ACTSPACE_REGISTRY`（默认 `https://registry.npmmirror.com`）解析具体版本，再安装该版本；从 npmmirror Node 镜像选择最新 Node 22，校验 SHASUMS 后放到 `~/.actspace/runtime/`，不改系统 Node。nono 0.80.0 和 ripgrep 14.1.1 随 npm 平台可选依赖安装，不支持 Alpine/musl；文件搜索优先用 `ACTSPACE_RG_PATH`，其次用平台包内的 rg，均未提供时才从 PATH 查找。Python 使用服务器自己的 `python3`。

程序、配置和数据在 `~/.actspace/`，命令链接在 `~/.local/bin/actspace-agent`，需要将 `~/.local/bin` 加入 PATH。首次安装默认无模型，作为「手」提供工具；工作区是 `~/workspace`（安装时创建；不用家目录，因为 Linux 沙箱做不到在可写目录里再禁读 `~/.ssh` 等，工作区和禁读路径重叠时 Host 启动就报错），监听 `0.0.0.0:4317`。重复运行安装脚本会升级并重启服务，保留现有配置、env 和数据。root 安装系统级 systemd 服务；普通用户安装用户级服务，并检查 linger：已开启则跳过，否则用 `loginctl enable-linger` 开启离线运行；无权限时在安装前退出，提示 root 执行命令后重试。没有 `XDG_RUNTIME_DIR` 的登录会话使用 `/run/user/<uid>` 连接用户总线。

密钥存于 `~/.actspace/env`（0600），systemd 用 `EnvironmentFile` 读取；配置文件不写 key，也不自动读取仓库 `.env`。`model add` 配置模型后，服务转为完整 Agent。`host serve` 启动时，`host.json` 里 key 不在的 provider 会被跳过并在 stderr 警告，一个不剩就以「手」启动（[设计 5.4](agent-seed-deploy-and-remote-model.md#54-缺-key-时当手起来)）；`host check` 仍按缺 key 报错。

从仓库开发启动：

```sh
pnpm --filter @actspace/runtime... build
pnpm --filter @actspace/agent-cli build
node apps/cli/dist/cli.js host init --config /absolute/path/host.json
node apps/cli/dist/cli.js host check --config /absolute/path/host.json
node apps/cli/dist/cli.js host serve --config /absolute/path/host.json
```

可编辑配置指定工作区、独立 dataRoot、Provider 地址和模型；相对路径以配置文件目录为基准。默认配置无需模型即可启动。

连接使用明文 `ws://IP:4317/rpc`，TLS 可选。同一网络路径上的人可能看到凭据与内容；V4 加密层交付前，公网部署请在云安全组只放行自己的 IP，或使用 SSH 隧道。`pair` 检测到公网地址会打印提醒。也可保持回环监听，通过既有 SSH 配置别名转发。Desktop 不接受未知 SSH 指纹，不忽略证书错误，不转发 SSH agent。

配置里可选 `customPluginsDisabled: true`：自写插件包的总开关（桌面端是设置里的 `tools.customPluginsDisabled`），打开后重启，Host 只加载内置插件；改回 `false` 再重启，已批准的自写插件包恢复。

开发测试可在 `serve` 命令显式添加 `--mock`。它仍使用真实 Host、持久化和网络协议，但不证明真实 Provider 可用。

## 配对与管理

安装后会打印版本、模式、工作区及连接码。之后在同一 OS 用户的另一个终端运行：

```sh
actspace-agent status
actspace-agent pair
actspace-agent pair --address YOUR_PUBLIC_IP
actspace-agent pair --ssh-alias SSH_ALIAS
actspace-agent model add --provider NAME --type anthropic-messages --base-url URL --model MODEL --auth-scheme bearer
actspace-agent devices
actspace-agent revoke DEVICE_ID
actspace-agent upgrade
actspace-agent uninstall          # 停服务、移除服务和命令链接，保留数据
actspace-agent uninstall --purge  # 同时删除 ~/.actspace
```

`upgrade` 重跑随包安装脚本，从 `ACTSPACE_REGISTRY` 取最新版本并重启服务。开发启动时将上述命令前缀换成 `node apps/cli/dist/cli.js`；可用 `--config` 指定配对等管理命令的配置。

连接码形如 `actspace://192.168.1.20:4317/K7QD-M2XP`，地址取默认路由网卡；云公网 IP 不在网卡上时，用 `pair --address` 指定。`pair --ssh-alias` 在直连码后多打印一行 `actspace+ssh://别名:端口/码`，两行共用一个配对码，先用掉的那个让另一个失效，别名须是 Desktop 上的 SSH 配置别名。`model add --auth-scheme x-api-key|bearer` 只对 `anthropic-messages` 有效，写进该 provider 的 `authScheme`。两种连接码的形式和部署命令的打印内容见[设计](agent-seed-deploy-and-remote-model.md#3-部署命令打印的内容)。Desktop 添加服务器时粘贴连接码，或填写地址和配对码。8 位配对码十分钟有效且只用一次，输错五次作废。token 在 Main 使用 safeStorage 加密保存，不交给 renderer；Host 仅持久保存 hash。移除 Desktop 连接不会停止 Host；要吊销设备权限需执行服务器 revoke。

重复添加已连接的 Host 会在消费配对码前按 HostId 拒绝。连接变化会刷新会话列表与标签；移除后当前已显示会话仍绑定原远端，位置显示“远端 · 未连接”。

新会话选择运行位置与 Host 发布的工作区、模型；会话创建后归属固定。统一列表显示本地及远端会话，服务器标签用于区分。远端不提供本机 Terminal、Git Review 或本机浏览器转发。Desktop 侧的运行目标、能力表、未就绪原因和远端会话的本地记录见[执行上下文规范](../frontend/front-workspace-git-worktree-context.md)「运行目标（本机与远端）」一节。

### 桌面端改模型

Desktop 经 `host.setModel` 给服务器配置、更换或移除唯一的模型（[设计 5.1](agent-seed-deploy-and-remote-model.md#51-协议)），服务器的 `host.describe` 带 `capabilities.setModel` 时才可用。该方法只在服务器空闲时接受：有进行中的 run、子 Agent、后台命令或手的工具调用时返回 `HOST_BUSY` 并带各自个数，配置不变。新配置先按启动时同一套校验整体通过再写入，key 只写进 `~/.actspace/env`，参数不进 RPC 日志。写入后在 systemd 下（有 `INVOCATION_ID`）回复发出后自动重启，否则只写配置，返回 `restart: "manual"`，需手动重启。

## 文件与断线

点击发送后才上传附件。分块及整体 hash 校验通过后接纳任务。Desktop 保存已尝试提交的 submissionId 和附件引用；重试继续使用同一身份。不会把新输入存为后台离线发送队列。单个文件上限 20 MiB、每次最多 10 个文件且合计不超过 50 MiB；明确超限拒绝会保留草稿供修改，不作为未知提交重试。

远端结果按 Session 所有权下载，工作区文件先固定快照。保存到 Mac 需要用户选路径，现有文件不自动覆盖。Agent 模式的“图片与文件”可选择普通文件。图片和有限大小文本可安全预览，其余文件下载；HTML/SVG 不作为活动网页打开。

断线期间保留已显示历史与草稿。发送、停止和审批在离线时禁用，草稿仍可编辑。断线自动重连、撤销后重新配对和超大单轮的分页已在本机夹具的真实界面上走查过；异常上传与大输出的其他组合没有逐项验证。

历史分页在预算允许时保留完整轮次；超大单轮可分成片段，没有对应用户消息的片段不显示整轮用量和工作时长。加载更早消息后恢复完整展示。

## 停机

```sh
node apps/cli/dist/cli.js host stop --config /absolute/path/host.json
node apps/cli/dist/cli.js host stop --config /absolute/path/host.json --force
```

普通停机停止接纳和领取新任务，等待现有 Run、子任务、审批和后台 shell 收尾。`host.setModel` 在回复发出后触发的也是这种普通停机。显式 force 请求取消并设置十五秒进程退出上限。下次启动不恢复 Loop 内存，已有队列保持暂停。不要删除 dataRoot 中的会话、Harness、设备及 artifact 数据来代替停机。

部署可参考 [systemd 示例](actspace-host.service.example)。示例不自动安装；路径、用户、环境文件均需按服务器调整。已在 Linux ARM64 容器内解压的 CLI 产物上验证独立 Host、审批、Shell、文件结果和维护重启；systemd 安装及真实云端部署尚未验证。

## 可运行验证

```sh
pnpm --filter @actspace/agent-host test
pnpm test:agent-host:process
pnpm test:agent-host:protocol
```

协议测试使用独立测试证书和隔离 sshd，不修改系统 SSH 信任。真实 SSH 测试要求 `/usr/sbin/sshd` 可用，日常 Desktop 单测默认跳过，需要专用命令显式启用。

## 架构与验证依据

内部装配、依赖与退出职责见[总体架构](agent-target-overall-architecture.md#独立-host-装配与退出)。P1–P5 与最终收尾已完成批准范围，验证边界见本页开头。
