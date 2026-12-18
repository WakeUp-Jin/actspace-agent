## [2026-12-17 21:35] | Task: 应用自己安装 Harbor，随包带 uv

### Execution Context

- **Agent ID**: 主会话编排，不亲自写后端。后端（A）、随包 uv（B）、设置页（C）、开发版验收（D）都由 Sonnet 子智能体执行，本篇 history 和文档收尾也由 Sonnet 子智能体写；计划由主会话（Opus 5.5）写。
- **Base Model**: 执行者 Claude Sonnet 5.5，主会话 Claude Opus 5.5
- **Runtime**: Claude Code CLI，macOS 本地工作区；`codex/optimize-harness-evolution` 分支原地做，接在评估环境三选一之后，只做本地提交，没有推送

### User Query

> 用户机器上不一定有 Harbor（也不一定有 Python 和 uv），评估不能再依赖它们。应用自己带 uv，用户在「设置 → 自进化」点「安装」，把 Harbor 装进应用自己的目录，可以填代理；评估、探测、验证 Key 一律用这一份。

### Changes Overview

**Scope:** `@actspace/shared`、`@actspace/harness-evaluation`、`@actspace/harness-engineer`、`@actspace/plugin-manager`、`apps/desktop`（主进程、设置页）、发布脚本和 CI、设计文档

**用户定的六点：**

- Harbor 不随包带，点按钮装。
- 一次装全 Modal 和 Daytona 两家的组件。
- `uv` 随包带。
- 一律用应用自己的 Harbor，不用用户机器上的。
- 代理只在安装时用。
- Harbor 钉 0.20.0。

**Key Actions：**

- **后端（A）**：
  - 共享契约新增 `EvaluationHarborStatus`（`installed`、`missing`、`outdated`、`installing`、`failed`、`unavailable`）和 `evaluationHarborInstallProblem`；云端卡片状态去掉 `component`、`componentError`，环境状态去掉 `base`；`installEvaluationComponent` 全部改名 `installHarbor(input)`，输入只有一个可选的 `proxyUrl`。
  - 评估插件新增 `harbor-install.ts`：用 uv 下载 Python 3.12，按 `harbor/requirements.lock`（带哈希、135 个包）把 Harbor 0.20.0、Modal、Daytona 装进 `<主目录>/runtime/harbor/<清单摘要>/`，装好写 `actspace-ready.json`。评估、探测、验证 Key 全用这一份；连接云端时不再先装组件，Harbor 没装好时返回「先安装 Harbor」。
  - 主目录布局加 `runtime/harbor`，桌面端 IPC 通道和守卫同步改名，核心目录文档同步。
- **随包 uv（B）**：新增钉版本（uv 0.11.3）的下载脚本 `scripts/evaluation/fetch-uv.mjs`，五个平台的 sha256 钉在 `uv-version.json`；`release-package.sh` 拉取 uv、mac 单独签名、打包后校验；主进程找到 uv 后用环境变量 `ACTSPACE_UV_PATH` 传给 Host。
- **设置页（C）**：「设置 → 自进化」新增 Harbor 行（安装、重新安装、更新）和收起的「高级设置」（代理地址）；云端卡片和连接弹窗去掉组件安装；Harbor 没装好时云端「连接」不可用；mock 支持 `&harbor=`、`&install=fail`；设置页规范 12b 补了一句。

### Design Intent (Why)

读代码看不出来的决定：

- **按清单摘要分目录。** 摘要是依赖清单内容 sha256 的前 16 位，装好后才写 `actspace-ready.json`，有它且摘要对得上才算 `installed`；摘要对不上而旧目录还在算 `outdated`。venv 里写死了路径，不能挪，所以不用「先装到临时目录再改名」。
- **不查 `PATH`，只认 `ACTSPACE_UV_PATH`。** 设了这个变量就以它为准，文件不在就是没有 uv；没设才找仓库 `dist/evaluation/uv/`。这样「没有 uv」可以确定地模拟，不随开发机状态变。
- **代理地址不保存，只在这一次安装用。** 评估时的代理不受它影响。
- **远程 Host 和服务器包不带 uv，显示「不可用」。** 不去查 `PATH`，也不让用户去装。
- **依赖清单用 `pnpm --filter @actspace/harness-evaluation harbor:lock` 生成。** 改了 `requirements.in` 要重新生成；Daytona 仍限定在 2.0 以下，原因见上一篇 history。

### 和计划的偏差

- A：
  - 设了 `ACTSPACE_UV_PATH` 就只认它，不再往上找仓库的 `dist/evaluation/uv`（原计划是找不到再退回去）。
  - `EvaluationEnvironmentCheckId` 去掉 `python`。
  - `checkEnvironment` 多一个 Harbor 状态参数。
  - 去掉密钥的办法是把代理地址作为 `secrets` 传给 `runCommand`，输出里换成 `[已隐藏]`，没有另写字符串函数。
  - 安装用例都在 `components.test.ts`，没有单独的 `harbor-install.test.ts`；超时 15 分钟的用例没写。
  - `requirements.in` 里加了两行中文注释。
  - `service.ts` 在检查通过后再取一次路径，取不到时返回「没有安装 Harbor」，只防装好后被删。
- B：
  - 开发说明（先跑 `pnpm evaluation:fetch-uv`）写在根 `README.md`，因为 `docs/` 下没有列出各类开发准备的地方。
  - 打包后的 uv 版本比对用 `grep` 前缀匹配，因为 uv 输出不是整行相等；Linux 也加了一处校验，Windows 只检查 `uv.exe` 存在。
  - `.github/workflows/release.yml` 的路径过滤加了 `scripts/evaluation/**`。
  - `uvExecutableName` 额外导出。
  - `service.ts` 传 `ACTSPACE_UV_PATH` 没有单独的测试，只靠路径解析测试和类型检查。
- C：
  - `HarborGroup` 把 Harbor 行和「高级设置」放在一个带边框的分组里，在卡片上面；代理格式错和「安装失败」同时存在时先显示格式错。
  - 已连接的云端卡片不管 Harbor 状态都能选中，只有没连接的受限制。
  - 安装请求被拒用设置页底部提示，请求抛错用「评估服务不可用。」。
  - 设置页规范 12b 补了一句 Harbor 行。

### 验证

- A：共享包类型检查、测试（484）、构建；`harness-evaluation` 类型检查、测试（146）、构建；`harness-engineer`（68）、`plugin-manager`（158）；桌面端 `ipc-guards.test.ts`（208）；`check:ipc-channels`、`check:home-layout`、`check:docs`；Biome 通过。冒烟真装一次（macOS arm64，走本机代理，主目录路径带空格）：装前 `missing`，装后 `installed 0.20.0`，14 秒，`runtime/harbor` 379 MB；`bin/harbor --version` 输出 0.20.0，适配器能导入。
- B：`pnpm test:fetch-uv` 8 条；`evaluation-resources.test.ts` 5 条；相关脚本测试 49 条；`bash -n scripts/release-package.sh`；真拉取 darwin-arm64 的 uv，版本输出 0.11.3；darwin-arm64 和 win32-x64 两个包自己算的 sha256 与官方一致，其余三个只用官方值。
- C：桌面端类型检查；两个 evolution 测试文件 29 条；桌面端全部测试 3744 条；`check:frontend-tokens`；Biome；模拟页面截图（默认、没装、安装中、失败、需要更新、不可用、高级设置、窄屏，浅色深色各一张），1100px 和 560px 下无横向溢出。
- 完整检查（提交前）：生成、构建、`check:packages`、`check:docs`、lint、全部类型检查、`pnpm test`、契约矩阵、`./scripts/ci.sh` 都通过。`pnpm test:scripts` 417 条里 1 条失败，是 `dev-process-runner.test.mjs` 的「Ctrl+C 后不留子进程」，等待超时；当时有一个验收用的开发版还在跑，单独重跑这个文件 7 条全过，本次没有改到它。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 开发版验收只做了第 1 项（Host 拿到 `ACTSPACE_UV_PATH`）。其余 14 项（设置页状态、坏代理、重复安装、假 Key 连接、摘要过期、uv 缺失、日志脱敏、退出无残留等）因为 agent-desktop 没有辅助功能权限、停进程被拦而没做。清单已抄进 `docs/todo.md`，用户之后让 Codex 验收。
  - Windows、Linux 没真装过，清单只在 macOS arm64 装过；Windows 只把路径（`Scripts\harbor.exe`、`uv.exe`）写对。linux、darwin-x64 的 uv 解包也没实测。
  - 完整打包（`release-package.sh`）没跑，uv 的签名和打包后校验只做了语法检查。
  - 带账号密码的代理只做了脱敏（单测），没有真的用带密码的代理装过。
- **遗留**：
  - 远程 Host 和服务器部署包没带 uv，评估环境显示「不可用」，按设计如此。
  - 开发版 Host 会继承启动终端里的 `http_proxy`、`https_proxy`，验收坏代理时要在没有这两个变量的 shell 里启动，否则可能被环境变量掩盖；设置页填的代理是否覆盖环境变量没验过。
  - 不支持离线安装和 PyPI 镜像。Harbor 升到 0.28 放评估 V3。

### Files Modified

- `packages/util/shared/src/{harness-evaluation,harness-evolution,home-layout}.ts`、`desktop-bridge/contract.ts`、`routes.ts`、`host-protocol/index.ts`、`runtime-v2/fixed-renderer.ts`
- `packages/harness-evolution/harness-evaluation/`（`harbor/requirements.{in,lock}`、`src/{harbor-install,components,providers,environment,harbor,replay,service}.ts`、`README.md`、`package.json`）
- `packages/harness-evolution/harness-engineer/src/{service,host-methods}.ts`、`plugin-manager/src/passive.ts`
- `scripts/evaluation/{fetch-uv.mjs,uv-version.json}`、`scripts/test/fetch-uv.test.mjs`、`scripts/release-package.sh`、`.github/workflows/release.yml`、`package.json`、`README.md`
- `apps/desktop/src/main/{index,service,evaluation-resources}.ts`、`ipc/{direct,guards}.ts`
- `apps/desktop/src/renderer/components/settings/evolution/`（含新增 `HarborGroup.tsx`）、`mock/harness-evaluation-fixture.ts`
- `docs/design-docs/自进化的方案设计/`（V2-02、V2-03、评估 V2 框架）、`docs/design-docs/core-directory-layout.md`、`docs/design-docs/frontend/front-设置页规范.md`、`docs/FRONTEND_VERIFICATION.md`、`docs/todo.md`
