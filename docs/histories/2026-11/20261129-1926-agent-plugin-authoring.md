## [2026-11-29 19:26] | Task: 自写插件底座：Agent 新增、修改、删除插件，停用和替换任何内置插件

### 🤖 Execution Context

- **Agent ID**: `Claude Code（主会话编排，子智能体实现和验证）`
- **Base Model**: `claude-opus-5-5、claude-sonnet-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 让 Agent 自己新增、修改、删除插件包，可以停用和替换任何一个内置插件，包括内核插件和 Host 插件。一次修改审批一次；工具类改动当前这一轮的下一步生效，内核插件下一条消息生效，Host 插件重启后生效；改坏了自动回退。V1 的 `plugin_manager` 链整体替换，所有内置插件都要能被"复制出来、原样替换回去"。

### 🛠 Changes Overview

**Scope:** `@actspace/harness-repo`（新）、`@actspace/plugin-sdk`（新）、`@actspace/plugin-manager`、`@actspace/harness-control`、`@actspace/boot`（启动器、已批准状态）、`@actspace/composition`、`@actspace/cordis-adapter`、`@actspace/runtime`、`@actspace/tool-runtime`、`@actspace/official-skills`（`actspace-docs`）、`@actspace/session-journal` 等 Host 插件的解耦、`apps/desktop`（主进程审批链和插件接口、渲染端插件页和审批卡）、`apps/cli`、`scripts/`。

**Key Actions:**

- **P0 契约**：`harness-repo/src/contracts.ts` 定义插件包、`patch.yml`、`manifest.json`、`harness.yml`、`EditRecord`、`SubmitResult`、`EditFailure`、`EffectiveTiming`；`boot/src/approved-state.ts` 定义已批准状态；目录位置、审批请求里的修改内容各有唯一的定义文件。三个先验证的探针都通过：原地替换单个插件（`IsolatedCordisTree.replace`）、Host 加载器接受产物地址、类型声明体积约 3.7 MB。
- **P1 解耦**：16 项解耦。错误类按形状识别；会话日志、Agent 目录服务只交出行为；状态键改 `Symbol.for`；已信任视图改打标记；共享模块名单改由脚本生成（81 个说明符）；内置插件源码副本（`plugin-sources/`、`package-sources/`）和类型声明（`plugin-types/`）随运行时包发布；新增 `check:plugin-identity` 检查，覆盖内核和工具插件。
- **P2 仓库和构建**：git 仓库、worktree、复制内置插件、检查（结构、导入、类型、组合）、构建、合并、放弃归档；一个插件包构建成一个产物；文件访问例外（可写根、只读目录、删除许可）由 Host 登记。
- **P3 生效和恢复**：三种生效方式（原地替换、换一整份 Harness、重启后）；启动器按 `pending → approved → last-good → builtin` 回退，写"正在尝试"标记，记崩溃过的提交；Host 插件的替换通道；`launchWithFallback` 桌面端和命令行共用；设置里的恢复开关 `tools.customPluginsDisabled` 和 `app:relaunch`；Harness 36 个条目和 Host 17 个条目的往返测试。
- **P4 工具和文档**：四个工具（`harness_inspect`、`plugin_edit_start`、`plugin_edit_submit`、`plugin_edit_discard`）、一次审批、`@actspace/plugin-sdk`、`actspace-docs`（`SKILL.md`、11 篇 reference、53 页插件页和 7 页 API 页由脚本生成、`tool-bundle` 模板）、定义漂移的审批前静态判断、端到端测试 14 例；删除 V1：`harness-hmr` 包、`plugin_manager` 的服务和 schema、`actspace-plugin-development` skill、会话绑定、`actspace.evolved.` 前缀。
- **P5 界面**：扩展 › 插件页的"自写插件包"一组（状态、开关、总开关、等待重启和回退提示条、立即重启）、插件修改审批卡（生效时机、改动、文件 diff、拒绝理由）、启动回退提示；主进程审批链把审阅内容和拒绝理由接到渲染端。
- **Electron 实机验收**：
  - 做法：在 herdr 里起交互式 Codex，用 `herdr agent prompt` 把任务交给它。Codex 用开发版应用的调试端口（`ACTSPACE_INSPECT_MAIN=9229`，界面进程 CDP 在 9230），通过 playwright-core 像用户一样操作；每次都用临时的 Harness 目录。
  - 为什么不用 Computer Use：它连不上开发版应用，`getApp` 超时。
  - 第一轮结果：9 通过，3 失败。三个失败都已修好，复验通过，12 条全部通过。
    - E3：提交检查用替身产物和已批准组合比较，没碰过的自写 Host 包都被算成"改了"，内核修改被判成重启生效。修法是按批准提交到分支的实际改动文件过滤，`hostCapabilities` 也只算这次碰过的包。
    - E4：真实会话里的提交结果块，形状和解析器假设的不一样，审批后的结果卡退化成普通日志行，没有"立即重启"。修法是按真实形状识别，测试也改用真实形状。
    - E5：回退到已批准版本时，插件页不显示原因。最后的规则是：有未处理的 `restart-failed` 修改时就显示，丢弃或修好后消失；提示条每个回退只弹一次。
- **文档收尾**：设计 12–15 状态改为已实现，按实际做法改写；删除 V1 的设计 05–10，仍成立的内容并进 12–15；`自进化的方案设计/README.md` 重写；同步 `harness-evolution`、`core`、`boot`、`skill` 的包 README 和 agent-runtime、subagent、沙箱、架构优化等设计文档对旧工具的描述；前端规范新增"扩展 › 插件页"和"插件修改审批卡"两节，演示稿删除。

### 🧠 Design Intent (Why)

V1 只能改自己生成的单文件工具，两次审批，改动要等下一条消息，其它内置插件改不了。目标是让 Agent 能像开发者一样改任何一块：所以先把内置插件解耦到"复制出来原样替换回去，行为一致"，再做仓库、检查、构建、审批、生效和回退。遇到改不了的插件，做法是修耦合，不加例外；往返测试是这条原则的把关。

和最初设计不一样、值得记住的地方：

- 产物是否过期用"共享模块名单的摘要"判断，不用应用版本号。开发期间版本号不变，包的内容会变。
- 回退用"崩溃过的提交"名单：进程中途崩溃的版本任何级别都不再选，不只是下一次跳过。
- Host 的 Patch 作用在"Host 加载表"上，不放进 Profile 组合：Host 的大多数行本来就不是组合里的条目。
- 复制来的内置插件，审批的 diff 以内置源码为基准，只显示 Agent 改动的地方。
- 工具定义变了（同一个 `name@definitionVersion`）时，原地替换会被工具登记表拒绝；审批前静态判断，能判断就直接按"下一条消息"处理，读不出的写法批准后由换一整份 Harness 兜底。
- 没写权限的工具：SDK 补一个每次都询问的 `ask`；不经 SDK 直接向工具运行时登记的仍默认放行。

### Unverified & Leftovers（未验证与遗留）

- **未验证**
  - Electron 验收 E1–E12 是在开发版上用 CDP 做的，操作的是网页层；原生窗口和菜单没有看。打包版里"立即重启"能不能自己重开窗口，没有验证。
  - 端到端和往返测试用脚本化模型和 `--mock` Host，没有用真实模型验证：Agent 能否照 `actspace-docs` 写出可用的插件、真实模型下的多轮修改和拒绝后重写。
  - 打包后的安装包没有验证：`plugin-types/`、`plugin-sources/`、`package-sources/` 合计约 8 MB，只用 `pnpm pack --dry-run` 确认它们在发布文件里；`构建并更新` 后的应用里启动器、重建、回退没有跑过。
  - 命令行远程 Host 的启动回退没有测试，只做了类型检查和原有测试；回退循环本身由运行时和桌面端的测试覆盖。
  - Windows、Linux 没有测。
- **遗留**
  - `apps/web` 没有对应界面，移动端收到插件修改审批时按通用审批显示；设置页的自写插件包也没有移动端入口。
  - 定义漂移的静态判断读不出计算出的定义（内置插件副本用的 `registerTools` 就是），"复制内置工具并改描述"时审批卡可能先写"下一步生效"，批准后实际换一整份 Harness，下一条消息才生效。
  - tool-runtime 不经 SDK 登记、又没写权限的工具仍默认放行；SDK 只管经它登记的工具。要不要在登记表里收紧，留待决定。
  - 原地替换时加载器先停旧的再启动新的，清理函数立刻执行；清理函数关掉了进行中的调用要用的资源，那个调用会失败。已写进 `actspace-docs` 的 `extension-points.md`，没有改加载器。
  - 用户强制退出应用也会留下"正在尝试"标记，那个版本之后不再试，要再试只能重新提交（新提交 id 不同）。
  - Host 插件统一按重启生效，内核插件统一按下一条消息生效；哪个通过了进程内替换的测试，再挪到更快的一类。
  - 不做清理旧版本、旧产物和 git 历史：旧版本的模块留在内存里直到重启，产物目录只增不减。
  - 其它 5 个包（`background-tasks`、`harness-evaluation`、`sandbox`、`session-journal`、`session-persistence`）里还有约 20 个测试文件没有引入 `vitest`，这些包没开 `globals`，整个文件一直没在跑（`tool-runtime` 和 `agent-loop` 里两个同类文件已补好）。已登记 `docs/exec-plans/tech-debt-tracker.md`。
  - 开发模式下"立即重启"不会自己重开窗口（验收时 6 次都是这样）：窗口一关，整条 `pnpm dev` 管线跟着退出，只能手动再起。只影响开发模式，没有改。
  - 插件页按插件 id 把回退记录对应到失败的修改，因为 `harness_inspect` 的 edits 里没有"这次尝试的提交"字段。要精确对应，得在 `InspectEdit` 加 `attemptedCommit`。
  - Codex 的 Computer Use 连不上开发版应用：`getApp` 超过 60 秒超时，Finder 和空白 Electron 窗口都能连上，原因没查清。实机验收改用 CDP。
  - 设计 04 是早期的可行性分析，里面会话绑定、续跑交接的方案已被取代，只在文首标明，没有删除。
  - `apps/desktop/src/renderer/mock/docs-fixture.ts` 的示例文件名里还有已删除的设计 05、10，只是 mock 数据，没有改。

### 📁 Files Modified

- `docs/design-docs/自进化的方案设计/`（12–15 改写，05–10 删除，README 重写，04、11 小改）
- `docs/design-docs/frontend/front-工作台布局与面板交互规范.md`、`front-中间消息区规范.md`、`README.md`、`plugin-edit-demo.html`（删除）
- `docs/design-docs/index.md`、`agent-runtime/agent-forms-and-modes.md`、`collaboration/agent-subagent-runtime.md`、`execution-safety/agent-沙箱设计.md`、`架构优化/02-插件结构设计.md`、`agent-plugin-runtime/` 下两篇
- `packages/harness-evolution/README.md`、`packages/core/README.md`、`packages/composition/boot/README.md`、`packages/skill/README.md`
- `packages/harness-evolution/harness-repo/`、`plugin-manager/`、`plugin-sdk/`、`harness-control/`
- `packages/composition/boot/src/approved-state.ts`、`launcher.ts`、`harness-generations.ts`
- `packages/core/runtime/src/harness/plugin-edits-host.ts`、`src/startup/launch.ts`、`src/profiles/host-selection.ts`
- `packages/skill/official-skills/skills/actspace-docs/`
- `apps/desktop/src/main/plugins/plugin-bundles.ts`、`apps/desktop/src/renderer/components/extensions/PluginBundlesGroup.tsx`、`messages/PluginEditApproval.tsx`、`components/PluginFallbackToast.tsx`
- 验收修复：`harness-repo/src/composition.ts`、`review.ts`、`plugin-manager/src/edits.ts`（E3）；`messages/plugin-edit-model.ts`（E4）；`main/plugins/plugin-bundles.ts`、`plugins-ipc.ts`、`extensions/plugin-bundles-model.ts`、`PluginFallbackToast.tsx`、`packages/util/shared/src/ipc/plugins.ts`（E5），以及对应测试
- `docs/ORCHESTRATION_GUIDE.md`（新）、`docs/PLANS_GUIDE.md`「编排模式」
- `scripts/check-plugin-identity.mjs`、`scripts/generate-shared-modules.mjs`、`scripts/test/plugin-edit-process.test.mjs`、`scripts/test/host-roundtrip-process.test.mjs`
