## [2026-12-01 08:30] | Task: 目录布局重构：主目录与桌面端目录

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话编排，子智能体按包实现（Opus 做代码包，Sonnet 做脚本、文档和检查），Codex 经 hc 做实机验收`
- **Base Model**: `claude-opus-5-5（主会话、代码包）、claude-sonnet-5-5（文档、脚本包）`
- **Runtime**: `Claude Code CLI，macOS；验收为真实 Electron 开发版 + Playwright CDP`

### 📥 User Query

> 数据散在桌面端 `userData`（`~/Library/Application Support/ActSpace/`）里，名字带 `-v2`，自写插件的目录和环境变量各自一套，规则文件只读两处、skill 来源也不全，开发版会直接改真实数据。讨论后确认：产品数据统一放进 `~/.actspace/`，桌面端目录只留桌面外壳的东西，参照 DeepSeek Harness；不写迁移代码，目前只有用户自己在用；`prompts/main-agent.md` 保留；密钥仍是明文加 0600 并进沙箱拒读名单；开发版默认隔离。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、session / shell / host / harness-evolution / composition / core 各包、`@actspace/prompt`（规则文件）、`@actspace/skill`、`@actspace/sandbox`、`apps/cli`、`apps/desktop`（主进程与渲染端的上下文面板）、开发启动与验收脚本、设计文档与官网文档

设计和决策见[目录布局设计](../../design-docs/core-directory-layout.md)。

**Key Actions:**

- **布局一处定义**：`packages/util/shared/src/home-layout.ts` 定义 `HOME_LAYOUT`、`DESKTOP_LAYOUT`、`homePath`、`desktopPath` 和两个解析函数，不引用 Node 模块，界面进程也能引用。环境变量改为 `ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`；旧的 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 设了就报错（命令行打印 `[LEGACY_PATH_ENV]` 并以 2 退出，桌面端在 `whenReady` 里用对话框显示后以 2 退出），不做别名。
- **目录改名**：`sessions-v2`→`sessions`，`artifacts-v2`→`artifacts`，用量数据库进 `cache/`，自写插件的四个目录合到 `harness/{repo,worktrees,state,artifacts,stats}`，命令行的 `runtime/tmp`→`tmp`，命令日志目录 `tmp/bash-v2`→`tmp/bash`。自写插件仓库固定在 `<dataRoot>/harness/`，去掉单独的 `harnessHome` 配置。
- **桌面端拆成两个根**：主进程用 `dataRoot`（主目录）和 `desktopRoot`（Electron `userData`）；窗口位置、本地更新、远程 Host 四项留在桌面端目录，其余进主目录。`configureAppPaths()` 在 ready 之前执行。设置里的 `systemPromptPath` 每次加载按当前主目录重算，不用文件里存的值。
- **规则文件两条链**：全局 `<主目录>/AGENTS.md` → `~/.agents/AGENTS.md`；项目从 git 根到工作区，每层 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md`、`CLAUDE.local.md`；内容相同只留一份，每条链 64 KB。每个文件是一个独立的上下文来源（新增 `host/shared-user-instructions`、`host/project-instructions/<相对路径>`）。
- **上下文面板的规则项**：每个规则文件一项，标题是绝对路径（`ContextPanelEntry.path` 带完整路径，可见文字先压缩目录再省略文件名，悬停提示是完整路径），展开是规则正文；token 估算和条目 key 不变。这部分改了 `@actspace/shared` 的 `context-entries.ts`、`context-estimate.ts`、`context-panel.ts`，超出包 C 原本的文件范围，由主会话批准。
- **Skill 来源顺序**：工作区 `.actspace/skills`、`.agents/skills`、`.claude/skills`，再 `<主目录>/skills`（标识 `actspace-home`，界面显示「主目录」）、`~/.agents/skills`、`~/.claude/skills`；删掉旧的 `<dataRoot>/.actspace/skills` 根和 `actspace-userData`、`actspace-userData-legacy` 标识。
- **密钥拒读**：沙箱端口按 `dataRoot` 算出 `secretsPath`，`sandboxTemplate` 把它并进 `denyRead`，工具和评估两种用途都拒读；可写目录包含它时策略被拒绝。桌面端、命令行、agent-host 和 `boot.ts` 的兜底都传入，有测试固定不会漏传。
- **日志滚动**：`apps/desktop/src/main/log-rotation.ts`，`desktop-v2.log` 严格大于 5 MB 时启动前改名为 `.log.1`，失败不影响启动。
- **输入框粘贴图片**：从 `tmp/composer-attachments` 改存 `<主目录>/artifacts/composer-attachments/`（`HOME_LAYOUT.composerAttachments`）。会话里记的是绝对路径，放在可整个删掉的 `tmp/` 下不合适；发送后附件字节已复制进会话的 artifact 库，只有排队中、未发送的消息依赖这个文件。
- **开发版隔离**：`scripts/dev-home.mjs`，`pnpm dev` 默认用 `~/.actspace-dev/` 和 `…/ActSpace Dev/`，开发主目录里没有 `settings.json` 且没设置 `ACTSPACE_HOME` 时，从正式主目录复制 `settings.json`、`secrets.json`（0600）、`workspaces.json`；启动时打印两个目录。验收脚本和夹具改用 `ACTSPACE_HOME` 加 `ACTSPACE_DESKTOP_DATA_DIR`。
- **检查脚本**：`pnpm check:home-layout` 扫代码和数据文件里的旧名字、`getPath("userData")` 的越界调用，以及 `join(dataRoot, "<布局字面量>")` 这类手写路径；接进 `test:scripts`。
- **本机数据复制**：不写迁移代码，用一次性命令把旧目录里的设置、密钥、会话、附件、插件状态、浏览器桥等复制到 `~/.actspace/`（会话新旧都是 45 个、28 MB），只复制不删除；命令不进仓库。
- **文档**：存储与可观测性边界、数据存储结构、自进化 11–14 号、skill 加载、上下文引擎、沙箱设计、可靠性、安全、前端验证和约 40 份现行文档同步；官网 `settings-and-data` 等 6 页和 `apps/site/CONTENT_SOURCES.md` 同步，官网新增「规则文件」「从源码运行时的数据目录」两节；`platform-data-root-is-a-cross-host-contract` 学习文档按新变量名改写；发布记录加 2026-12-01 一条。

### 🧠 Design Intent (Why)

- **只问一句"是不是只属于这台电脑上的桌面外壳"。** 命令行、本机 Host 和桌面端要共用设置、密钥和会话，它们就不能放在桌面端目录里；卸载或清空桌面端目录不能丢会话。这样备份或换电脑只需要带走主目录。
- **一处定义布局。** 之前路径字面量散在几十个文件里，漏改一处就会读写两个位置。常量模块加 `check:home-layout`，把这类漂移变成检查失败。
- **旧变量报错，不做别名。** 别名会让旧脚本继续工作，但数据落在哪就说不清了；报错更容易发现。
- **不写迁移代码。** 用户确认目前只有自己在用，旧数据用一次性命令手动复制，旧位置不读、不删。
- **规则文件照 DeepSeek Harness**：读全局两份和项目一条链、内容相同只留一份，不读 `~/.claude/CLAUDE.md`（那常常是写给 Claude Code 的话）。
- **`cache/` 必须能重建，`tmp/` 可整个删。** 附件路径写进会话，所以不能放 `tmp/`，这是实机验收才暴露的问题。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - Windows、Linux 没有实机，默认位置只有 `home-layout` 的单元测试覆盖三个平台。
  - 安装版（打包后的 dmg）没有实机验收，只验了开发版；安装版第一次启动、`构建并更新` 之后的目录、本地更新 helper 写桌面端目录的 `tmp/local-update/` 都没在安装版上看过。
  - 资源监控窗口位置持久化（V10）是用主进程移动窗口验证的，没用鼠标拖。
  - 开发版第一次启动时复制设置和密钥、真实模型下的会话、自写插件、沙箱拒读 `secrets.json`、worktree 目录、`ACTSPACE_HOME` 指向临时目录的命令行运行、用 `ACTSPACE_HOME=~/.actspace` 打开复制过来的旧会话，在开发版上通过了实机验收；命令行那一项用的是 `--mock`，不是真实模型。
- **遗留**：
  - 规则超过 64 KB 的提示放在 `RuntimePromptSource.notices`，界面暂不展示（放进 `warnings` 会让整轮失败），所以用户看不到哪些文件被跳过。已登记到 `docs/exec-plans/tech-debt-tracker.md`。
  - 旧会话里的附件记录的是旧位置 `~/Library/Application Support/ActSpace/tmp/composer-attachments/` 的绝对路径。已发送的附件字节在会话 artifact 库里，主要影响排队未发送的消息和直接引用这个路径的显示。实机验收时保留旧目录，旧附件能显示；删除旧桌面端目录前要知道这一点。旧位置的数据目前没有删。已登记到 `docs/exec-plans/tech-debt-tracker.md`。
  - 上下文面板里已有会话里算好的规则项标题，要等新请求之后才变成路径。
  - 设置文件升级时写的 `settings.v*.backup*.json` 仍在主目录顶层，没有单独建目录。
  - 录制的真实会话数据（`apps/desktop/src/main/test/fixtures/surface-derived/`、`context-trusted/`）里含旧路径文本，改了会改变 token 估算、让等价测试失败，所以没改，`check:home-layout` 排除这两个目录。
  - 实机验收时看到、不在本次范围的问题：切换工作区后分支选择器残留旧分支状态，第一次提交报分支不存在（原有问题）；实机复验后确认不再出现 Chromium 缓存目录的报错。
  - 清理旧位置、旧功能残留和 `~/.actspace/logs`、`~/.actspace/runtime/0.1.0` 要另外向用户确认后再做，目前都没删。

### 📁 Files Modified

- `packages/util/shared/src/home-layout.ts`（新）、`packages/util/shared/src/index.ts`、`packages/util/shared/src/context-entries.ts`、`context-estimate.ts`、`context-panel.ts`
- `packages/session/**`、`packages/shell/**`、`packages/host/**`、`packages/harness-evolution/**`、`packages/composition/**`、`packages/core/**`（路径换成 `homePath`、去掉 `harnessHome`）
- `packages/context/prompt/src/host-context.ts`（规则两条链）、`packages/skill/skill/src/discovery.ts`
- `packages/sandbox/sandbox/src/policy.ts`、`node-ports.ts`
- `apps/cli/src/args.ts`、`runtime-v2/data-root.ts`、`runtime-v2/host.ts`、`runtime-v2/run.ts`
- `apps/desktop/src/main/index.ts`、`app-paths.ts`、`log-rotation.ts`（新）、`composer-attachment-service.ts`、`runtime-v2/runtime-registry.ts`
- `apps/desktop/src/renderer/trajectory/context-sections.ts`、`components/extensions/SkillsSection.tsx`、`components/right-panel/context/ContextEntryList.tsx`
- `scripts/dev-home.mjs`（新）、`scripts/run-electron-dev.mjs`、`scripts/check-home-layout.mjs`（新）、`apps/desktop/scripts/**`
- `docs/design-docs/core-directory-layout.md`、`core-storage-and-observability.md`、`core-data-storage-design.md`、`docs/design-docs/frontend/front-聊天输入框规范.md`、`front-Context面板规范.md`
- `docs/releases/feature-release-notes.md`、`apps/site/src/content/docs/settings-and-data.md`
