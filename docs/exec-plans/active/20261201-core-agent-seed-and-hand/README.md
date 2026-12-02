# 种子 Agent 与「手」（V1）

## 目标

做完[设计规范](../../../design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)里 V1 的全部内容：

- **服务器这一边：**
  - 一行脚本就能在 Linux 服务器上装好种子 Agent。
  - 不配模型时，服务器当「手」，把工具交给桌面端的 Agent 调用。
  - 配了模型时，服务器是完整 Agent，桌面端连上去操作。
- **桌面端这一边：**
  - 用连接码，按 IP 加端口直连。
  - 服务器的工具变成本地会话里的一组远端工具，审批在桌面端做。
  - 远端会话补上子 Agent、后台任务、上下文三个面板。
- **沙箱：** Linux 上的命令在沙箱里跑。改到 `.git/hooks` 或 `.git/config` 的，命令跑完后还原。

## 范围

- 包含：规范第 5–12 节，改动位置见规范第 13 节。
- 不包含：
  - V2–V4：手机连服务器、中继、连接加密。
  - 手模式的自进化。
  - 桌面端当「手」。
  - 真正发布到 npm：要用户给组织名、登录 npm，发布时再做。这份计划用本地 registry 演练发布和安装。
  - 真实服务器验收：用户之后提供服务器，作为收尾后的人工项。

## 背景

- 每个执行者先读这些：
  - `AGENTS.md`。
  - 设计规范全文，尤其是第 7、8、15 节。
  - 本计划的「约束」和「决策记录」。
  - `docs/ORCHESTRATION_GUIDE.md`。
- 界面照 [demo](../../../design-docs/frontend/core-agent-connect-demo.html) 里选中的方向做。
- 现有 Host 的用法见 `docs/design-docs/agent-plugin-runtime/agent-host-guide.md`。

## 约束

- **不分期。** 每个包把自己那部分全部做完，不先做一部分。
- **共享契约只有一处。** Host 协议的新方法、新事件、`host.describe` 新字段，以及审批和投影里的 `origin` 类型，都以 `packages/util/shared/src/host-protocol`（和 `origin` 所在的共享类型文件）为准。这些文件归 A 包写，别的包只读。要改的话停下来，报给主会话。
- **协议号不升。** 新能力靠 `capabilities.hand` 判断。
- **去掉旧的限制，不留开关。** 「非回环地址必须配 TLS」的强制直接删掉；「没有模型就启动不了」的检查也直接删掉。
- **构建要拿锁。** `pnpm install`、`pnpm build`、`pnpm build:deps` 一律用 `tmp/core-agent/locked.sh <命令>` 跑。这个脚本是一个 `mkdir` 锁，派活前由主会话建好。
- **执行者的规则。**
  - 不提交、不推送、不改本计划。
  - 别人的文件报错不修，过一会儿重跑一次；还错就写进报告。

## 风险

| 风险 | 怎么应对 |
|---|---|
| Codex 写的代码质量没底 | B 包先做。主会话逐行审改动、跑测试。不过关就交给 Opus 重做，D 包也改给 Opus |
| Docker Desktop 的 Linux 内核或 seccomp 不支持 Landlock | 容器用 `--privileged` 起。还不行的话，沙箱几项改到真实服务器上验，写进遗留 |
| 本机是 arm64，容器默认也是 linux/arm64 | x64 只在模拟环境里验证装得上、能启动，沙箱等真实服务器再验 |
| 改主 Agent 的组装和 Tool Runtime，影响本地会话 | A 包跑完现有的全部测试。验收时也验一遍本地会话的工具、审批和子 Agent |

## 工作包

| 包 | 做什么 | 能改的目录 | 依赖 | 写法 | 执行者 |
|---|---|---|---|---|---|
| A 服务器端 | 规范第 5、6 节；第 7–10 节服务器这一边；第 8 节的共享类型 | `packages/util/shared/src/host-protocol` 及 `origin` 所在的共享类型文件、`packages/core/runtime`、`packages/core/agent`、`packages/host/agent-host`、`packages/llm/llm-service`、`packages/context/context-compaction`、`packages/web/tool-web`、新的 `packages/hand/hand-service`、`apps/cli/src`、`pnpm-lock.yaml`、插件加载器等生成文件 | 无 | 分工 | Opus（`opus-worker`） |
| B Linux 沙箱 | 规范 7.4 节的做法 B | `packages/sandbox/sandbox` | 无 | 分工 | Codex（`gpt-6.1-sol`，推理 high，卡住时 xhigh） |
| C 桌面端 | 第 7 节桌面这一边、第 9 节桌面这一边、第 10 节的三个面板、第 12 节界面、`explore` 预设 | 新的 `packages/hand/tool-remote-hand`、`packages/subagent/subagent`、`apps/desktop`、`packages/util/shared` 里的桌面 IPC 契约、`pnpm-lock.yaml`、桌面构建图 | A | 分工 | Opus（`opus-worker`） |
| D 安装发布 | 第 11 节全部；nono 从平台子包里找；`upgrade`、`uninstall` 命令；重写 Host 使用文档的启动和配对部分；本地 registry 演练 | `scripts/`（发布、平台子包、安装脚本及测试）、`apps/cli/package.json`、`apps/cli/src` 里 `upgrade` 和 `uninstall` 两个命令、`packages/sandbox/sandbox-nono`、`agent-host-guide.md` | A；B 审过关 | 分工 | Codex（同 B） |
| 验收 | 命令检查、Docker 容器里装服务器、开发版桌面端连上去逐项验 | 只写 `tmp/core-agent/acceptance/` | A–D | 步骤，见 [acceptance.md](acceptance.md) | Sonnet（`sonnet-worker`） |

**批次：**
1. 第一批：A、B 并行。
2. 第二批：C、D 并行。
3. 第三批：验收。

发现的问题交回原来那个包的执行者修，修完再验一遍。

**为什么这样分：**
- A 包里是一条依赖链：先定共享类型，再让 Host 不配模型也能启动，最后做手服务。所以放在一个包里。
- B 和 A 不改同一处文件，可以同时做。
- C 和 D 都要用 A 定下的协议和命令，所以放第二批。
- D 的 nono 平台子包在发布时由脚本拼到 `dist/` 下，不是工作区里的包，所以不改锁文件。这样锁文件在第二批只归 C 一个包。

### A 服务器端

- **不配模型也能启动：**
  - 种子清单只通过 `disabledPlugins` 关掉插件，还要把默认关闭的条目带上。
  - 加 `disabledHostEntries`。
  - 主 Agent 的形态按实际启用的条目裁剪。
  - 主 Agent 的工具放行规则，加上「运行时登记的工具」。
  - 不配模型时，Host、llm-service、压缩插件、`apps/cli` 都能启动。压缩插件等到真要压缩时才去找模型路由。
  - 没有搜索 key 时不注册 `web_search`。
- **手服务（新包）：**
  - 工具清单、手会话、`hand.evaluate`、`hand.call`、按 `callId` 去重、取消、断线后等 30 秒。
  - 权限上限在交给 Tool Runtime 之前就压下来。
  - 结果用 `hand.result` 送回。
- **协议和连接：**
  - `host.describe` 新增字段；工具清单变了发 `hand-tools-changed` 事件；补 `sessions.panel`。
  - 明文 `ws://`，默认监听 `0.0.0.0:4317`。
  - 8 位配对码，输错 5 次作废。
  - 连接码，以及 `pair --address`。检测到公网地址时打印提醒。
- **命令行：** `pair`、`model add`、`status`、`devices`、`revoke`。已有的补全，没有的新加。
- **验证：**
  - 跑这些命令：
    ```
    pnpm typecheck
    pnpm --filter @actspace/agent-host test
    pnpm --filter @actspace/runtime test
    pnpm --filter @actspace/agent test
    pnpm test:agent-host:protocol
    pnpm test:agent-cli:process
    pnpm check:plugin-catalog
    pnpm check:packages
    ```
  - 新测试至少覆盖：
    - 不配模型启动后，`host.describe` 返回 `role: "hand"`。
    - 工具清单：没有搜索 key 时 13 个，有 key 时 14 个，且不含子智能体、插件管理、`present`。
    - 桌面传「完全访问」时，按「默认」判断要不要问。
    - 同一个 `callId` 只执行一次。
    - 取消后结果是 `aborted`。
    - 断线超过 30 秒，结果是 `outcome-unknown`。
    - 配对码只用规定字母表里的字符；输错 5 次作废。
    - 不配模型时，压缩插件能正常挂载。

### B Linux 沙箱

- **做什么：**
  - Linux 的命令沙箱模板去掉禁写要求，改成「守护路径」。macOS 不变。
  - 沙箱里每次跑命令，前后都对守护路径拍快照、对比、还原，转成后台任务的命令也一样。
  - 工作树的 `.git` 是一个文件，指向别处的 git 目录，这时守护它指向的目录和公共目录。
  - 还原失败时，结果标成 `failed`，写出没还原成功的路径。
- **验证：**
  - 跑这些命令：
    ```
    pnpm --filter @actspace/sandbox test
    pnpm typecheck
    ```
  - 新测试覆盖：
    - Linux 上能选中 nono 后端；macOS 模板不变。
    - 新增、修改、删除钩子文件，改钩子的权限位，改 `.git/config`：都会还原，结果里写明改了哪个路径。
    - 工作树的情况。
    - 还原失败的情况。
    - 后台任务跑完后检查的情况。

### C 桌面端

- **做什么：**
  - 新包 `tool-remote-hand`：
    - 远端工具以 `<前缀>__<工具名>` 注册成本地的代理工具，名字超过 64 个字符的规则照规范。
    - 收到 `hand-tools-changed` 就刷新工具清单；离线超过 60 秒，移除这台服务器的代理工具。
    - 桌面端提供给它用的 Host 端口。
  - 子 Agent 能用远端工具；`explore` 预设加上远端的只读工具。
  - 审批卡和工具行显示服务器名：只在执行中和等审批时显示，失败的行保留。
  - 桌面端连接：地址校验接受 `ws://`；能解析连接码。
  - 设置里的服务器列表，工具清单可以收起。
  - 远端会话的三个面板。
- **验证：**
  - 跑这些命令：
    ```
    pnpm typecheck
    pnpm --filter @actspace/desktop test
    pnpm --filter @actspace/subagent test
    pnpm lint
    pnpm check:frontend-tokens
    pnpm check:frontend-theme
    pnpm check:ipc-channels
    pnpm check:renderer-bridge
    pnpm check:desktop-build-graph
    ```
  - 新测试覆盖：
    - 代理工具的命名和截断。
    - 离线后移除代理工具、重连后加回来。
    - `explore` 预设里有远端只读工具。
    - `origin` 进到审批卡和投影里。

### D 安装发布

- **做什么：**
  - 在 `pnpm package:agent-cli` 的基础上加发布配置。
  - 用一条命令在 `dist/agent-cli-release/` 打出这三个包：主包、linux-x64 平台子包、linux-arm64 平台子包。
  - 安装脚本：
    - 先解析 `latest`，再按具体版本号下载。
    - 从 npmmirror 下载 Node 22，并用 SHASUMS 校验。
    - 写 `~/.actspace/env`。
    - root 用户写系统级 systemd 服务；普通用户写用户级服务，并开启 linger。
    - 装完打印连接码。
    - 读环境变量 `ACTSPACE_REGISTRY`。
  - `upgrade`、`uninstall` 两个命令。
  - nono 按平台子包的路径查找。
- **验证：**
  - 跑这些命令：
    ```
    pnpm test:release-scripts
    pnpm test:agent-cli:package
    pnpm --filter @actspace/sandbox-nono test
    sh -n <安装脚本>
    pnpm check:docs
    ```
  - 新测试覆盖：
    - 解析版本号。
    - 选 Node 版本，校验 SHASUMS。
    - root 和普通用户各自生成的 systemd 服务文件。

## 验证方式

- 每一批做完，主会话审所有改动，然后跑：
  ```
  pnpm typecheck && pnpm test && pnpm lint && pnpm check:docs && pnpm check:packages && pnpm check:plugin-catalog
  ```
- 实机验收照 [acceptance.md](acceptance.md) 做：
  - 在 Docker 里模拟服务器，桌面端用开发版。
  - 开发版用隔离的目录，不碰真实数据。

## 进度记录

- [x] 2026-12-01 设计规范定稿；分包和执行者已确认。
- [x] 第一批：A、B（2026-12-02）。B：sandbox 56、tool-shell 206 测试通过。A：hand-service 17、agent-host 103、runtime 214 等测试通过，报告见 `tmp/core-agent/report-A.md`；`test:scripts` 3 条失败归 C 修。
- [x] 2026-12-02 B 审查：质量过关（测试覆盖工作树、链接替换、还原失败、前后台），D 交给 Codex。要求改两处：正常结束不杀存活子进程、提示改英文。
- [x] 第二批：C、D（2026-12-02）。C：desktop 3276、tool-remote-hand 33、subagent 39 条测试通过，test:scripts 失败已清零；D：三个发布包、本地 registry 安装冒烟通过。整体验证（typecheck、lint、8 项检查、pnpm test）全部通过。
- [x] 验收，修复，复验（2026-12-02）。第一轮失败项由 A、C、D 修完；整体验证暴露 8 条进程测试夹具（工作区包含数据目录）和本地 registry 走代理，D 已修。第二轮复验（Sonnet，新容器重装）全部通过，0 失败；9.2 amd64 受阻，5.6/5.7 沿用第一轮结果。
- [x] 收尾文档：history `docs/histories/2026-12/20261202-0600-core-agent-seed-and-hand.md`；遗留登记到技术债「种子 Agent 与「手」遗留」。
- [x] 第三轮：用户的真实 x64 服务器（Ubuntu 24.04，普通用户安装）验收通过；发现发布包混入 macOS `._*` 文件，D 已修（打包设 `COPYFILE_DISABLE`、`--no-mac-metadata`，测试断言三包无 `._*`/`.DS_Store`）。公网直连没验（安全组未放行）。
- [ ] 开 PR（等用户说）；真实服务器、x64 验收后再删本计划目录和连接 demo。

## 决策记录

- **2026-12-01 执行者。** B、D 交给 Codex（`gpt-6.1-sol`，推理 high，必要时 xhigh），A、C 交给 Opus，验收交给 Sonnet。
  - 用户的考虑：Opus 成本高，但为省钱写出差代码，之后重构更贵。
  - 所以只把范围窄、能用测试判断对错的包交给 Codex，先试 B。
- **2026-12-01 Codex 的包用分工写法。** 计划写法指南的默认做法是 Codex 用步骤计划。这里不这样做，原因有两条：
  - B、D 的范围窄，规范里的做法已经写到细节。
  - Codex 自己读代码。
  - 质量靠主会话逐行审来控制。
- **2026-12-02 B 扩权。** 后台任务结束的接点在 `packages/shell/tool-shell/src/node-ports.ts`，B 扩到这个包，只改它和相邻测试、README。
- **2026-12-02 守护范围。** 正常结束后还活着的子进程不杀（保持原有行为，`cmd &` 起的服务照常运行）；只守护可写根目录这一层的 `.git`，和 macOS 一致。已写进规范 7.4。
- **2026-12-02 A 完成后的归属调整。** 新包要登记进契约矩阵：`scripts/contract-matrix/`、`scripts/test/host-roundtrip-process.test.mjs`（Host 条目数）和生成的 `agent-contract-matrix.generated.md` 在第二批归 C（C 也加新包），D 不碰。
- **2026-12-02 D 审查。** 三个包都打出来了：主包 27 MB，平台子包各约 12 MB；主包里没有 macOS 原生文件。npm 解包会丢掉符号链接，所以发布模式用 hoisted 部署，内部依赖放进 `vendor/`。要求改一处：systemd 单元里 `EnvironmentFile=`、`WorkingDirectory=` 去掉引号。已改（家目录含空格或换行时直接拒绝安装），D 完成。
- **2026-12-02 C 的偏离（接受）。** 审批在代理工具的执行函数里调 `requestApproval`，不走权限合约（合约拿不到 sessionId、callId 和服务器的授权建议）。结果：自动审核模式下远端的询问交给人审；子 Agent 不能弹审批，遇到要审批的远端调用直接失败，和本地子 Agent 一致；服务器的产物在本机显示成一行说明。远端面板里的停止、后台命令输出、全文读取、子 Agent 实时动态没有接（Host 没有入口），对应按钮已隐藏。
- **2026-12-02 第一轮验收（Docker arm64）。** 通过：安装、连接手、工具数 13→14、沙箱还原、完全访问仍进沙箱、断线（硬断）、离线移除和恢复、本地会话不受影响、完整 Agent 对话和子 Agent/上下文面板、配对和撤销。失败并派修：
  - A：默认工作区是家目录时沙箱起不来 → **默认工作区改成 `~/workspace`**（已写进规范第 11 节和第 15 节第 10 条），重叠时 Host 启动报错；远端 `uname -a` 也要审批，查原因；`model add --help`；重启提示区分 root。
  - C：拒绝后显示「失败」和带前缀的名字；explore 没有远端读取工具；远端会话进不了后台任务面板；远端审批卡不显示命令。
  - D：普通用户开不了 linger 就退出；服务器没有 ripgrep（放进平台子包）；核实 `upgrade`、`uninstall`。
  - 不改：`docker stop` 时服务器优雅关机，命令被杀后结果是「失败（信号）」，服务器明确知道结果，不算「不确定」；硬断线（`docker kill`）得到「不确定」，符合 7.5。「远端机器」上下文没做，改为写在每个代理工具的说明里（规范 7.2 已改）。
  - 修复结果：A 四项完成；远端 `uname -a` 要审批不改——本机「默认」模式下 `bash` 除命中会话授权外一律询问，两边规则一致。D 三项完成（linger 先检查、rg 14.1.1 进平台子包、两个命令补帮助）。
  - 受阻：amd64 容器起不来（Docker Desktop 没有 amd64 模拟，装模拟器被拦），x64 留给真实服务器。
  - 遗留：桌面端「移除」不会在服务器上撤销设备；「完全权限」确认框说命令不在沙箱中运行，对远端不成立。
- **2026-12-01 验收环境。** 先用 Docker 容器模拟服务器，用户之后提供真实服务器再验。
- **2026-12-01 npm 发布。** 真正发布不算本计划完成的条件。发布时用户给组织名，用 `! npm login` 登录一次。

## 执行模式

编排模式：主会话只派活、审改动、跑验证，自己不写实现。

- Opus 和 Sonnet 用 Agent 工具派活，类型分别是 `opus-worker` 和 `sonnet-worker`。
- Codex 用 `hc run --bg --name core-<包> --cwd <本 worktree> codex "<任务说明>"` 派活，要用 Full Access。

每份任务说明都写：先读 `AGENTS.md` 和本计划；只改自己的目录；构建要拿锁；不提交。

## 收尾

按 `docs/PLANS_GUIDE.md`「计划完成时」：

1. 更新 `agent-host-guide.md` 和设计规范的状态。
2. 没覆盖的项写进 history 和 PR 描述：真实服务器、x64 上的沙箱、npm 真正发布。
3. 删除本目录，去掉 `docs/exec-plans/README.md` 里的那一行。
4. 实现验收通过后，删除连接 demo。
