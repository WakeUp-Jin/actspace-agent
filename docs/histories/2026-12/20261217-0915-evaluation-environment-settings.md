## [2026-12-17 09:15] | Task: 评估环境三选一，Key 填在应用里，自进化设置搬进「设置 → 自进化」

### Execution Context

- **Agent ID**: 主会话编排，不亲自写后端。设计规范（D）、契约与存储与通道（A）、评估插件（B）、设置页（C）由 Sonnet 子智能体执行；验收原定交给 Codex，Codex 的服务端整晚繁忙，改由 Sonnet 子智能体做；本篇 history 和文档收尾也由 Sonnet 子智能体写。
- **Base Model**: 执行者 Claude Sonnet，主会话为 Claude
- **Runtime**: Claude Code CLI，macOS 本地工作区；`codex/optimize-harness-evolution` 分支原地做，接在自进化页改版之后，只做本地提交，没有推送

### User Query

> 评估在哪跑，从「本机 / 云端（写死 Modal）」改成三张卡片里选一张：本机 Docker、Modal、Daytona。云端两家的 Key 在应用里填，点「连接」后应用自己装 Harbor 的组件、验证 Key、保存。自进化的设置从自进化页的弹窗搬进「设置」里新的「自进化」页。

### Changes Overview

**Scope:** `@actspace/shared`、`@actspace/settings`、`@actspace/agent-host`、`@actspace/harness-evaluation`、`@actspace/harness-engineer`、`@actspace/plugin-manager`、`@actspace/official-skills`、`apps/cli`、`apps/desktop`、设计文档

**用户能感知到的变化：**

- 评估环境三选一：本机 Docker、Modal、Daytona，在「设置 → 自进化」里选。页面分三组：定时运行、评估环境、评估。
- Modal、Daytona 的 Key 在应用里填，存进 Host 的密钥文件，和模型密钥同一种存法。环境变量和 `~/.modal.toml` 里的登录信息不再算数。
- 点「连接」后，应用先装这一家缺的 Harbor 组件，再验证 Key，通过才保存。卡片上显示遮盖过的 Key（前 4 位、省略号、后 4 位）。
- 运行设置从自进化页的弹窗搬进「设置 → 自进化」，弹窗删除。自进化页 `⋯` 菜单里的「运行设置…」改成「设置」，点了跳到这个页面。「立即运行」仍在自进化页。
- 原来的「切云端要先确认」那一步和「评估环境」检查列表删除：确认换成连接弹窗里的一行提醒「评估时，模型的 API Key 会发送至 Modal」；检查结果直接写在卡片上，Python 或 Harbor 缺失时在这一组顶部显示一行。
- 旧设置里的 `cloud` 读作 `modal`；旧文件里的 `cloudConfirmed` 读到时忽略，下次保存时消失。

**Key Actions：**

- **设计规范（D）**：把本次的规则和界面写进自进化的方案设计（V2-02、V2-03、评估 V2 框架）和设置页规范，新增「12b. 自进化」。
- **契约、存储、通道（A）**：
  - `EvaluationPlace` 取值改成 `local | modal | daytona`，字段名 `evaluation.place` 不变。
  - Host 密钥文件新增用途 `evaluation`，登录信息通过 `EvaluationCredentialsPort` 读写，明文不出 Host。
  - `harness.evolution` 的 `checkEnvironment` 换返回类型，新增 `installEvaluationComponent`、`connectEvaluationProvider`、`disconnectEvaluationProvider` 三个方法，桌面端加三个通道和守卫。
- **评估插件（B）**：新增 `providers.ts`（验证 Key）和 `components.ts`（探测和安装组件）；`environment.ts`、`docker.ts`、`service.ts` 按选中的环境把对应登录信息传给 Harbor，并先清掉另一家的变量；组件正在安装时开始的评估不跑，结果是「未评估」。`plugin-manager` 的评估前预检改为只看 Python 和 Harbor。
- **设置页（C）**：「设置」导航「能力」组最后加「自进化」，三张环境卡片、连接弹窗、数据集和次数设置；模拟数据支持 `&view=settings` 和一组状态参数；删除原来的运行设置弹窗。

### Design Intent (Why)

读代码看不出来的决定：

- **只认应用里保存的 Key。** 用户要的是「选一家，填 Key，保存就能用」。如果环境变量和 `~/.modal.toml` 也算，就会出现「显示已连接，但看不到 Key、也断不开」的状态。
- **界面显示遮盖过的 Key。** 模型密钥只显示有没有；这里要让用户看出连的是哪一个，所以显示前 4 位和后 4 位。遮盖在 Host 里做，明文不出 Host 进程。
- **安装和连接分两次调用，不做成一次。** Host 请求最长等 30 秒，安装可能要几分钟。界面要分别显示「正在安装」和「正在验证」，所以 `installEvaluationComponent` 开始安装后立刻返回，界面每 3 秒调一次 `checkEnvironment` 看进度。安装进行中 `checkEnvironment` 不重新探测，直接返回上一次的状态并把正在装的那一家标成「安装中」。
- **用 `uv tool install --force` 装组件，不往工具环境里直接加包。** 直接加的包会在用户下次 `uv tool upgrade` 时被清掉；`--force` 会写进 uv 的记录，能留住。代价是会重装本机的 Harbor 工具环境，用户自己另外装过的 Harbor 附加包会被去掉。
- **断开会清掉保存的内容；断开的正是选中的那一家时，环境回到本机 Docker。** 一次只用选中的那一家，不自动切换。第一次连上的那一家自动成为选中的环境。
- **缺组件自动装，不另给安装按钮。** 用户点「连接」后，缺什么由应用自己装。
- **提醒一行取代确认步骤。** 原来要先点「确认并切换到云端」，现在在连接弹窗里写一行「评估时，模型的 API Key 会发送至 Modal」，提交前没有单独的确认。
- **不接 Harbor Hub，不接别的云端；云端回放不做，回放仍只在本机 Docker。**
- **字段名 `evaluation.place` 不改，只换取值。** 改名要多动十几处，没有收益。
- **验证 Key 用 Harbor 自己的解释器跑一小段脚本。** 退出码 0 表示通过，3 表示对方不认这个 Key，其余一律算连不上。这样验证用的就是评估时真正会用的那一份环境。
- **Daytona 的 SDK 必须钉在 2.0 以下。** 实测 Harbor 0.20.0 和 Daytona SDK 2.x 不兼容（Harbor 里 `_HAS_DAYTONA` 为假），安装时必须带 `daytona<2`。安装命令同时钉住 Harbor 当前版本，并把每次要保留的组件全部写出来，所以连了 Modal 再连 Daytona，Modal 的组件不会丢。Harbor 升级后要重新确认这条。
- **组件安装失败写进状态，不走返回值。** 安装在后台跑，失败后卡片显示「缺少 Modal 组件」，再打开弹窗时显示上一次失败原因的最后一行（最长 300 个字符，先去掉密钥）。

### 验证

主会话跑了全量检查：重新生成、构建、lint、类型检查、全部测试、契约矩阵、CI 脚本，全部通过。

截图验收 15 项（模拟页面，对照连接界面的参考稿）、开发版真机验收 10 项（只用开发版数据目录、全程只用假 Key），共 25 项。验收原定交给 Codex，Codex 的服务端整晚繁忙，改由 Sonnet 子智能体做。

第一轮 23 项通过，2 项不通过：

- 在没连接的云端卡片上按方向键，会弹出连接弹窗（方向键应该只移动焦点）。
- API 地址填错时，弹窗里显示的是英文的内部报错，不是约定的中文提示。原因是桌面端主进程的守卫先用共享校验拦下，Host 里的中文提示走不到。

两处都已修，并在模拟页面上复验通过（方向键现在只移动焦点，Enter 和空格才选中或打开弹窗；地址在界面上先校验，守卫和 Host 对大小写的判断也对齐了）。代码审查另外指出安装时 Harbor 的版本号可能被并发的探测改掉，已改成探测后立刻取成局部值。

开发版真机上实际看到的事实：

- 假 Token 连接 Modal：先约 10 秒安装组件，再验证，被拒绝，弹窗不关，输入保留；第二次直接验证，没有安装那一步。
- 装完 Daytona 组件后，`uv tool list --show-with` 显示 `harbor v0.20.0 [with: modal, daytona<2]`，Harbor 版本没变，Modal 的组件还在，别的 uv 工具不受影响。
- 断网（代理指向不可用地址）时连接 Modal，约 21 秒后显示「连不上 Modal，请检查网络后重试。」
- 日志和密钥文件里搜不到假 Key；被拒绝的 Key 没有存下来。
- 开发版关闭时没有残留的 `uv`、`harbor`、`python3` 和 Electron 进程。

代码审查读了组件安装、Key 验证、环境探测、Host 端口和设置页全部文件，没有发现 Key 外泄的路径。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 用真实的 Key 连接 Modal 和 Daytona。验证「通过」那一支只在假脚本里跑过；真 Key 连上、断开，要用户在「设置 → 自进化」里自己做一遍。
  - 在云端真跑一次评估：两个版本都跑起来、日志里没有登录值、耗时和账单。
  - 从访达启动应用时，页面是否如实显示。那时 `PATH` 里没有 `~/.local/bin`，`harbor`、`uv` 都找不到，要看页面是否明说。本次只从终端启动过。
  - 打包后的版本没验。
  - 「Docker 没有运行」「没有安装 Docker」两种状态只在模拟页面里验过，真机上要停 Docker 才能造，没有动用户的 Docker。
- **遗留**：
  - 一次连接最坏约 33 秒，略超 Host 的 30 秒上限：探测最长 8 秒，验证最长 20 秒，验证进程不响应中断时超时后还要再等约 5 秒才强杀。只在探测很慢、验证进程又不响应中断时遇到；离线实测是 21 秒。超过时界面拿到的是请求超时的通用错误，不是「连不上」的中文提示。
  - 数据集的添加和移除按渲染时的旧列表整体保存，连续快速操作可能丢一次改动。手工操作碰不到，脚本或连点才会遇到。
  - 评估测试机（在用户自己的服务器上跑评估）这次没做，用户 2026-12-17 定下先不做，已记在 `docs/todo.md`。
  - 评估容器用的 Linux 命令行包要重打后才和源码一致，下次真跑评估前重打（`plugin-manager` 这次改过），已记在 `docs/todo.md`。
  - 上面要用户自己做的两项真机检查，记在 `docs/todo.md` 的「Modal 云端真跑」下面。

### Files Modified

- `packages/util/shared/src/{harness-evaluation,harness-evolution-settings,harness-evolution}.ts`、`desktop-bridge/`、`host-protocol/index.ts`、`runtime-v2/fixed-renderer.ts`
- `packages/settings/settings/src/secrets.ts`
- `packages/host/agent-host/src/node-ports/evaluation-credentials.ts`
- `packages/harness-evolution/harness-evaluation/src/{providers,components,environment,docker,service,types,manifest,plugin}.ts`
- `packages/harness-evolution/harness-engineer/src/{service,host-methods}.ts`
- `packages/harness-evolution/plugin-manager/src/passive.ts`
- `packages/skill/official-skills/skills/actspace-docs/references/plugins/harness-evaluation.md`
- `apps/cli/src/runtime-v2/{host,host-adapter}.ts`
- `apps/desktop/src/main/ipc/{direct,guards}.ts`
- `apps/desktop/src/renderer/components/settings/evolution/`、`settings/{SettingsNav,SettingsPage,SettingsPrimitives}.tsx`、`harness-evolution/`、`mock/harness-evaluation-fixture.ts`
- `docs/design-docs/自进化的方案设计/`（V2-02、V2-03、V3-03、评估 V2 框架、README）、`docs/design-docs/frontend/front-设置页规范.md`、`docs/FRONTEND_VERIFICATION.md`、`docs/todo.md`
