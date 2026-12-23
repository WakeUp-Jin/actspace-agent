# 独立 Agent Host

独立 Host 持有会话、任务、审批、模型连接和凭证。断开客户端不会取消服务中的任务。Web / PWA 通过 WebSocket 的 `/rpc` 连接，可由 `webRoot` 同源托管，见 [Web 客户端设计](../frontend/front-web-pwa客户端规范.md) 和 [开发与托管流程](../../../apps/web/README.md)。

> **2026-12-12　服务端与 HostClient 已使用 `actspace-host/2`。** 握手核对程序版本和实际能力，不兼容旧握手。桌面主进程通过 CLI 启动本机独立服务，握手后转发请求。

## 启动

Linux x64 / arm64（glibc，需 systemd）用安装脚本。发布包名默认是 `@actspace/agent-cli`，请确认所用仓库已发布包含本版协议的版本。

```sh
curl -fsSL https://registry.npmmirror.com/@actspace/agent-cli/latest/files/scripts/install.sh | sh
```

脚本从 `ACTSPACE_REGISTRY`（默认 `https://registry.npmmirror.com`）解析并安装具体版本。它从 npmmirror Node 镜像选择最新 Node 22，校验 SHASUMS，放到 `~/.actspace/runtime/`，不改系统 Node。nono 0.80.0 和 ripgrep 14.1.1 随 npm 平台可选依赖安装，不支持 Alpine/musl。文件搜索依次使用 `ACTSPACE_RG_PATH`、平台包内的 rg 和 PATH。Python 使用服务器的 `python3`。

安装目录为 `~/.actspace/`。把命令链接所在的 `~/.local/bin` 加入 PATH。root 安装系统级服务，普通用户安装用户级服务。脚本检查并尝试开启 linger，无权限时按提示请管理员处理。没有 `XDG_RUNTIME_DIR` 时通过 `/run/user/<uid>` 连接用户总线。再次安装会升级并重启，已有 `host.json` 不会被初始化覆盖。旧版模型配置、环境密钥和桌面配对凭证不会自动迁移。

| 启动方式 | 入口 | 监听与认证 |
| --- | --- | --- |
| 手动 | `host init`、`host check`、`host serve` | 初始 `127.0.0.1:4317`，`allowedOrigins` 为空。手动运行固定回环并过滤通配来源。其他设备不能直接连回环地址 |
| Linux 服务器 | 初始化、检查和运行都带 `--systemd`。安装脚本生成的单元用 `host serve --systemd` | 按配置监听，初始 `0.0.0.0:4317`、`allowedOrigins: ["*"]`。设备须配对 |
| 桌面子进程 | 供应用用内置 Node 执行 `host serve --desktop --replace --config <home>/host.json` | 回环随机端口。必须有 Node IPC，父进程交付临时令牌，核对就绪消息后以 `auth.local` 认证。不能直接在终端模拟 |

从仓库手动启动时，选择一个新目录。`host init` 只需运行一次。

```sh
pnpm --filter @actspace/agent-cli... build
node apps/cli/dist/cli.js host init --config /absolute/path/host.json
node apps/cli/dist/cli.js host check --config /absolute/path/host.json
node apps/cli/dist/cli.js host serve --config /absolute/path/host.json
```

### 配置和凭证

默认读取 `~/.actspace/host.json`，也可设置 `ACTSPACE_HOME` 或显式传 `--config`。相对路径按配置文件所在目录解析。手动初始化的 `dataRoot` 为 `.`，工作区为 `~/workspace`。桌面端首次生成配置时使用数据目录旁的同名工作区，默认 `~/.actspace-workspace`，开发版为 `~/.actspace-dev-workspace`。工作区应与服务私有目录分开，避免可写范围覆盖沙箱禁读的凭据目录。

| 文件 | 保存内容 |
| --- | --- |
| `host.json` | 启动配置，包括数据目录、工作区、监听、TLS 证书和私钥路径、允许来源、网页目录、主机名、手及插件选项。不能放 `providers`、`defaultModel` 或模型密钥 |
| `<dataRoot>/service-settings.json` | 设置版本、模型连接及用途、密钥引用、插件选择和上次可用组合 |
| `<dataRoot>/secrets.json` | 设置插件维护的第 2 版密钥，按模型连接、订阅、语音、图像、搜索、远端连接和管理用途分开。Unix 要求属于运行用户的普通文件、单一硬链接、权限 0600，检查失败拒绝启动 |
| `<dataRoot>/host-auth/devices.json` | 配对设备和令牌哈希。桌面本机启动令牌只留内存 |

安装脚本和 CLI 都通过设置插件写入模型密钥。服务不从 `env`、`.env` 或环境变量取模型密钥，systemd 单元不加载 `EnvironmentFile`。一次性的 `run --model` 只在指定模型没有配置时，才用 `LLM_PROVIDER` 这组变量建一个只在本次运行里生效的临时连接，给评估容器用（见 `apps/cli/README.md`）。无模型可作为「手」启动。[host check](../../../apps/cli/src/runtime-v2/host-command.ts)按[模型配置](../../../packages/settings/settings/src/models.ts)检查已启用、有地址且至少有一个已启用模型的连接，遇到首个缺少凭据的连接即报告编号并失败。检查通过不代表已联通服务商。

默认 `ws://IP:4317/rpc` 是明文。服务器请限制允许来源和网络访问范围，配置 TLS 或使用 SSH 隧道。`pair` 检测到公网地址会提示。设置 `customPluginsDisabled: true` 后重启只加载内置插件，改回 `false` 再重启可恢复已批准的自写插件。

开发测试可在 `serve` 命令显式添加 `--mock`。它仍使用真实 Host、持久化和网络协议，但不证明真实 Provider 可用。

## 配对与管理

安装后会打印版本、模式、工作区及连接码。之后在同一 OS 用户的另一个终端运行：

```sh
actspace-agent status
actspace-agent pair
actspace-agent pair --address YOUR_PUBLIC_IP
actspace-agent pair --ssh-alias SSH_ALIAS
actspace-agent devices
actspace-agent revoke DEVICE_ID
actspace-agent upgrade
actspace-agent uninstall          # 停服务、移除服务和命令链接，保留数据
actspace-agent uninstall --purge  # 同时删除 ~/.actspace
```

`upgrade` 重跑随包安装脚本，从 `ACTSPACE_REGISTRY` 获取版本并重启服务。开发时可以将命令前缀替换为 `node apps/cli/dist/cli.js`。上例中 `status`、`pair`、`devices`、`revoke` 可用 `--config` 指定配置文件，`upgrade` 和 `uninstall` 不接受此参数。参数解析见[服务命令](../../../apps/cli/src/runtime-v2/seed-command.ts)。

连接码形如 `actspace://地址:4317/配对码`。云公网 IP 不在网卡上时用 `pair --address` 指定。`pair --ssh-alias` 另打印 `actspace+ssh://别名:端口/码`，别名取自客户端的 SSH 配置。两行共用一个一次性配对码，十分钟有效，输错五次作废。移除客户端连接不会停服，撤权请在服务器执行 `revoke`。服务向外配对时由连接插件通过 `remote` 端口保存凭证，旧桌面的 `safeStorage` 凭证须重新配对。

每个真实数据目录只允许一个写入者。`status`、`pair`、`devices`、`revoke`、`stop` 经本机管理通道访问运行中的服务。操作前核对数据目录，避免与其他实例混用。业务插件装配失败时，服务仍可报告 `blocked`，经认证后可用 `recovery.status`、`recovery.disable`、`recovery.rollback` 和 `host.restart` 处理。

### 添加或更新模型

把示例中的连接编号、地址、模型和密钥文件路径换成自己的值。自定义配置目录时给 `model add` 也传同一个 `--config`。

```sh
actspace-agent model add --provider NAME --type anthropic-messages \
  --base-url URL --model MODEL --auth-scheme bearer --default \
  --key-stdin < /path/to/private-key-file
```

`--model` 可重复，`--default` 选第一个模型为默认。`--auth-scheme` 只用于 `anthropic-messages`，可选 `x-api-key` 或 `bearer`。在线时经本机管理通道提交，离线先拿目录锁。设置插件先核对版本，再暂存新密钥、原子切换引用，生效后再清理旧值。默认、辅助和自动审批路由一起切换，后续请求生效，无需重启。发生版本冲突先重读配置。

[远程模型下发](agent-seed-deploy-and-remote-model.md)第 5 节说明桌面桥、两端服务及版本冲突处理。新建普通会话默认归 `agt_main`，模型依次取会话选择、实例选择和服务默认。

## 文件与断线

桌面通过独立服务进行单跳转发、分块读写和独立订阅。

点击发送后才上传附件。分块及整体 hash 校验通过后接纳任务。Desktop 保存已尝试提交的 submissionId 和附件引用；重试继续使用同一身份。不会把新输入存为后台离线发送队列。单个文件上限 20 MiB、每次最多 10 个文件且合计不超过 50 MiB；明确超限拒绝会保留草稿供修改，不作为未知提交重试。

Host 以 `host-uploads/` 保存经此路径上传的正文和任务绑定。定时清理不会删除已确认的附件，备份时还要保留待核对清单。见[存储设计](../core-data-storage-design.md)第 2 节。

远端结果按 Session 所有权下载，工作区文件先固定快照。保存到 Mac 需要用户选路径，现有文件不自动覆盖。Agent 模式的“图片与文件”可选择普通文件。图片和有限大小文本可安全预览，其余文件下载；HTML/SVG 不作为活动网页打开。

断线重连后先重新取快照和输出起点。每个观察按连接、编号和代次隔离，保留来源和游标。断线期间保留已显示历史和草稿，发送、停止和审批待重连后恢复。

历史分页在预算允许时保留完整轮次；超大单轮可分成片段，没有对应用户消息的片段不显示整轮用量和工作时长。加载更早消息后恢复完整展示。

## 停机

```sh
node apps/cli/dist/cli.js host stop --config /absolute/path/host.json
node apps/cli/dist/cli.js host stop --config /absolute/path/host.json --force
```

普通停机停止接纳和领取新任务，等待当前轮、子任务、审批和后台命令收尾。`--force` 设 15 秒退出上限。桌面子进程断管会中断在途任务。下次启动在 Space 装好后统一恢复，按账本把符合条件的中断轮续在队首。用户已停止的不续，主动暂停仍保留，后台命令不重放。不要靠删除数据目录来停机。

部署单元由[安装脚本](../../../scripts/agent-cli/install.sh)按安装用户和目录生成。`host serve --systemd` 使用服务模式的监听配置。排障时先核对服务管理器实际加载的单元，包括服务账户、权限掩码、工作目录、启动参数、重启策略和停机超时。停机用相应的服务管理命令，直接停止子进程会被重新拉起。

## 可运行验证

```sh
pnpm --filter @actspace/agent-host test
pnpm test:agent-host:process
pnpm test:agent-host:protocol
```

协议测试使用独立测试证书和隔离 sshd，不修改系统 SSH 信任。真实 SSH 测试要求 `/usr/sbin/sshd` 可用，日常 Desktop 单测默认跳过，需要专用命令显式启用。

## 架构与验证依据

实现分工见 [V1 启动、退出和密钥](../架构优化/服务边界-V1-03-启动退出和密钥.md) 和 [重启恢复](../架构优化/服务边界-V1-04-重启.md)。已验证的场景和未覆盖范围见[独立服务](../../histories/2026-12/20261212-1750-service-boundary-v1.md)与[桌面窗口联验](../../histories/2026-12/20261213-0312-service-boundary-window.md)。
