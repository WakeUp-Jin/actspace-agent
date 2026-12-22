# 目录布局：主目录与桌面端目录

本文规定 ActSpace 在用户电脑上把文件放在哪、这两个地方怎么称呼、路径怎么解析。

状态：2026-11-30 确认，2026-12-01 实现。过程见 [history](../histories/2026-12/20261201-0830-directory-layout.md)。

## 1. 两个目录

| 名称 | 默认位置 | 放什么 |
|---|---|---|
| **主目录** | `~/.actspace/` | ActSpace 的全部产品数据。桌面端、命令行、本机 Host 共用。 |
| **桌面端目录** | macOS `~/Library/Application Support/ActSpace/`（就是 Electron 的 `userData`） | 只属于这台电脑上这个桌面应用的东西。命令行不读也不写。 |

另有一个不归 ActSpace 独占的 **共享目录** `~/.agents/`：别的 Agent 工具也读它，ActSpace 只读其中的规则和 skill。

### 判断规则

一样东西放哪，只问一句：**它是不是只属于这台电脑上的桌面外壳？**

- 是：放桌面端目录。典型的有窗口位置、本地更新配置、客户端偏好、Electron 自己的缓存。
- 不是：放主目录。会话、缓存、构建产物这些用户不会去读的东西也放主目录，收在子目录里，因为命令行和 Host 也要用它们。

由此得到两条可以直接依赖的性质：

- 清空桌面端目录会丢失客户端偏好和界面状态。会话、服务设置、密钥和规则留在主目录。
- 备份服务数据时保留主目录。另需保留桌面偏好时，同时备份桌面端目录中的 `client-settings.json`。

## 2. 主目录

```text
~/.actspace/
├── AGENTS.md              全局规则，用户写
├── skills/                用户级 skill；设置里安装的也放这里
├── prompts/main-agent.md  设置页「主 Agent 系统提示词」编辑的文件
├── host.json              启动配置和工作区等服务参数
├── service-settings.json  服务设置、模型配置和密钥引用
├── computer-use-applications.json  本机操控电脑的应用身份摘要，首次记住或重置时写入
├── secrets.json           模型和工具的密钥，明文，权限 0600
├── workspaces.json        工作区列表
├── sessions/<会话 id>/    会话日志、命令日志、transcript.md
├── artifacts/             会话附件和工具产物；composer-attachments/ 是输入框粘贴的图片
├── worktrees/<id>/<仓库>/ 为工作区创建的 git worktree
├── harness/
│   ├── repo/              自写插件仓库，Agent 编辑
│   ├── worktrees/         每次插件修改用的 worktree
│   ├── state/             批准记录、修改记录、选择记录
│   ├── artifacts/         插件构建产物，按内容寻址
│   ├── stats/             Harness 统计
│   └── evolution/         Harness 自进化：设置、状态、运行目录、评估基线与结果、自建题（V2-03 第 6 节）
├── agents/<agentId>/      名册里的 Agent：agent.json（身份和模型）；配置在 harness/repo/agents/<agentId>/（Space V1）
├── spaces/<spaceId>/      每个 Space 一个目录：space.json、board.jsonl、messages.jsonl、subscriptions.json、events.jsonl、library/（Space V1）
├── plugins/               插件自带的程序（浏览器桥）
├── runtime/python-ext/    Python 扩展层
├── runtime/harbor/        评估用的 Harbor：按依赖清单摘要分目录的 Python 环境，加 uv 下载的 Python（python/）；设置「自进化」里点「安装」才有
├── cache/                 可以整个删掉、会自动重建的数据（用量数据库、模型目录增量 model-catalog.json、会话列表摘要 session-summaries.json）
├── run/                   运行中的应用才有的文件：本机入口的套接字 entrance.sock（外部引擎 Agent），退出时删掉
└── tmp/                   临时文件
```

约定：

- 顶层只放用户会直接打开的文件和少数几个目录名。机器数据一律收进有名字的子目录。
- `cache/` 里的东西必须能从别处重建。删掉 `cache/` 不能丢任何会话事实，这条和[数据存储结构与职责](core-data-storage-design.md)「核心约束」一致。
- Runtime 退出保留 `tmp/scripts/<sessionId>/`。连续 7 天未动或对应会话已删除时定期清理，见[脚本执行](tool-system/agent-script-execution.md)。
- 目录名不带版本后缀。格式升级靠文件里的版本字段，不靠改目录名。
- 主目录里没有 `logs/`：现在没有往主目录写日志的代码。命令行或 Host 以后要写日志，写到 `logs/`。

### 自写插件的四个目录

`harness/repo` 和 `harness/worktrees` 是 Agent 的编辑范围。`harness/state` 和 `harness/artifacts` 由 Host 写，Agent 的修改工具不直接写它们。它们放在同一个 `harness/` 下，是为了备份和排查时一眼看全；谁能写哪一个，由[修改流程与生效](自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)规定，不靠目录位置隔离。

## 3. 桌面端目录

```text
~/Library/Application Support/ActSpace/
├── Cache、Cookies、Local Storage 等   Electron 自带
├── resource-monitor-window.json      资源监控浮窗的位置
├── startup-theme.json                上次选的主题；建窗口前用它定窗口底色和第一帧配色，丢了只回到跟随系统
├── engine-paths/<engine>.json        本机 Claude Code 和 Codex 各自的路径与配置版本
├── local-update.json                 本地构建更新的配置
├── client-settings.json              快捷键、资源悬浮窗等客户端偏好
├── logs/desktop-v2.log               桌面端主进程日志
└── tmp/local-update/                 更新包和更新日志
```

跨服务连接由独立服务管理。旧桌面端通过系统钥匙串加密的配对凭据不能直接沿用，需要重新配对。见[连接和凭证](架构优化/服务边界-V2-02-连接和凭证.md)。

各平台的默认位置沿用现在的规则：Windows 是 `%APPDATA%\ActSpace`，Linux 是 `$XDG_DATA_HOME/ActSpace`（没设置时 `~/.local/share/ActSpace`）。

## 4. 路径解析

### 环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `ACTSPACE_HOME` | 主目录 | `~/.actspace`，所有平台相同，不按 XDG 拆分 |
| `ACTSPACE_DESKTOP_DATA_DIR` | 桌面端目录 | 见第 3 节 |

- 值是空白时当作没设置。
- 旧变量 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 不再支持。设置了其中任何一个，桌面端和命令行启动时直接报错，错误信息写明改用 `ACTSPACE_HOME`。不做别名，避免旧脚本悄悄把数据写到意料之外的地方。
- 命令行的 `--data-dir` 仍然有效，优先级高于 `ACTSPACE_HOME`，含义是"这个进程的主目录"。

### 一处定义

主目录的位置和里面每个子路径的名字，只在 `@actspace/shared` 的一个模块里定义。其它代码通过它取路径，不自己写 `"sessions"`、`"harness"` 这样的字面量。`pnpm check:home-layout` 检查这一点。

这个模块不引用 Node 的模块，主目录所在的用户目录由调用方传入，所以界面进程也能安全引用它。

### `dataRoot` 这个名字

Runtime 各包的参数仍然叫 `dataRoot`，含义是"这个 Runtime 持久化用的根目录"：

- 桌面端和命令行传的是主目录。
- 远程 Host 传的是它配置文件里的 `dataRoot`，那就是这个 Host 的主目录。

所以自写插件仓库的位置不再单独配置，固定是 `<dataRoot>/harness/`。Host 换了 `dataRoot`，仓库、批准记录、产物一起跟着走，不会出现仓库和批准记录对不上的情况。

桌面端主进程里，桌面端目录另用一个名字（`desktopRoot`），不和 `dataRoot` 混用。

## 5. 规则文件

规则分两条链，全局在前，项目在后。

**全局链**，只读 `AGENTS.md`：

1. `<主目录>/AGENTS.md`
2. `~/.agents/AGENTS.md`

不读 `~/.claude/CLAUDE.md`。它常常是写给 Claude Code 的话，对别的 Agent 是噪音。

**项目链**，从离工作区最近的含 `.git` 的上级目录开始，一层一层读到工作区目录。工作区不在任何 git 仓库里时，只读工作区目录这一层。每一层按这个顺序读：

1. `AGENTS.md`
2. `CLAUDE.md`
3. `AGENTS.local.md`
4. `CLAUDE.local.md`

两条链共用的规则：

- 文件不存在或内容为空就跳过。
- 去掉首尾空白后内容完全相同的文件只保留第一份。很多仓库的 `CLAUDE.md` 和 `AGENTS.md` 内容一样，或者互相是软链接。
- 每条链合计最多 64 KB。超出后，后面的文件不读，并在规则来源的 `notices` 里记一条提示（不进 `warnings`：`warnings` 非空会让整轮失败）。界面暂时不展示这条提示。
- 上下文面板里每个文件单独一项，显示它的路径。

不做的：读取或编辑文件之后再去发现更深层目录里的规则文件。按路径逐步披露由[渐进式披露](上下文管理引擎设计/agent-progressive-disclosure.md)负责。

## 6. Skill 来源

按顺序扫描，同名时靠前的生效：

1. `<工作区>/.actspace/skills`
2. `<工作区>/.agents/skills`
3. `<工作区>/.claude/skills`
4. `<主目录>/skills`
5. `~/.agents/skills`
6. `~/.claude/skills`

`<主目录>/skills` 既是用户自己放 skill 的地方，也是设置里安装 skill 的落点。扫描深度、数量上限和解析规则不变，见 [Skill 加载](tool-system/agent-skill-loading.md)。

## 7. 系统提示词文件

`<主目录>/prompts/main-agent.md` 保留，由设置页读写。

它的路径固定按当前主目录计算。设置里的 `systemPromptPath` 字段每次加载时重算，不使用存下来的旧值。这样把设置文件复制到另一个主目录（比如开发版的主目录）时，不会指回原来那个文件。

这个文件目前只有设置页在读写；Agent 运行时的规则来源是第 5 节的规则文件。

## 8. 密钥

- `secrets.json` 在主目录，明文 JSON，权限 0600。命令行与本机服务共用设置插件，桌面端通过服务管理凭据。
- 工具沙箱和评估沙箱的拒读名单包含这个文件的真实路径。沙箱里的命令读不到它。
- 沙箱关闭时，文件权限挡不住 Agent 自己运行的命令。这是已知限制。改用系统钥匙串不在本次范围内。
- 向外配对的服务把远端凭据也保存在自己的 `secrets.json`，见第 3 节。

## 9. 开发版

`pnpm dev` 默认不碰真实数据：

| | 正式版 | 开发版 |
|---|---|---|
| 主目录 | `~/.actspace/` | `~/.actspace-dev/` |
| 桌面端目录 | `…/ActSpace/` | `…/ActSpace Dev/` |

- 隔离由开发启动脚本负责：它在启动 Electron 前设置上面两个环境变量。应用自己的默认值永远是正式版的位置。
- 所有工作区和 worktree 的开发版共用同一套开发目录，不需要每个 worktree 重新配置模型。
- 开发主目录第一次使用时（里面没有 `settings.json`），脚本从正式主目录复制 可用的旧 `settings.json` 和 `workspaces.json`。不复制服务配置、身份、密钥或会话。之后不再同步。
- 想让开发版用真实数据：启动前自己设置 `ACTSPACE_HOME=$HOME/.actspace`。脚本不覆盖已经设置的值。
- 自动化验收和测试继续用各自的临时目录，显式传 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR`。

## 10. 日志和临时文件

- 桌面端主进程日志：安装版写桌面端目录的 `logs/desktop-v2.log`；从仓库启动的开发版写仓库的 `logs/`，和现在一样。
- 启动时如果 `desktop-v2.log` 超过 5 MB，把它改名为 `desktop-v2.log.1`（覆盖旧的那份），再从空文件开始写。日志最多占两份文件。
- 每个会话的命令日志跟着会话走，在 `sessions/<id>/bash-log/`。
- 桌面端和命令行的 Runtime 临时文件都放 `<主目录>/tmp/`。本地更新的临时文件放桌面端目录的 `tmp/`。

## 11. 没有迁移

新布局不读旧位置，也没有迁移代码。旧版本留在 `~/Library/Application Support/ActSpace/` 里的会话、设置等文件不会被读取、移动或删除。

要保留旧数据，手动把它们复制到主目录里对应的新名字下。这和[平台数据根的经验](../learnings/2026-08/platform-data-root-is-a-cross-host-contract.md)里"不自动合并或删除旧目录"的结论一致。

## 12. 排除的方案

| 方案 | 为什么不用 |
|---|---|
| 按"用户会不会编辑"分：规则和 skill 放主目录，设置、密钥、会话留在桌面端目录 | 命令行和桌面端要共用设置和会话，它们就不能属于桌面端。卸载桌面端也会连带删掉会话。 |
| 按 XDG 拆成配置、数据、缓存三棵树 | 每加一种文件都要先分类。一个根目录最容易说清，也和 `~/.claude`、`~/.codex` 这类工具一致。 |
| 全部放桌面端目录 | 路径带空格、藏在资料库里，用户和 Agent 都不方便用编辑器、git 和命令行去看。 |
| 把客户端偏好与服务配置混存 | 独立服务和桌面端分别维护各自的字段，桌面通过合并视图展示两部分。 |
| 保留旧环境变量作别名 | 旧脚本会继续工作，但数据落在哪就说不清了。直接报错更容易发现。 |
| 把代码里的 `dataRoot` 全部改名 | 改动面很大，行为没有变化。只把含义写清楚。 |
| 密钥改用系统钥匙串 | 钥匙串和应用身份绑定，命令行和开发版读不到。需要单独设计。 |

## 13. 参照：DeepSeek Harness

布局参照 DeepSeek Harness 的做法（源码快照提交 `da00f7f5`，调研日期 2026-11-30）：

- 它把全部产品数据放在 `~/.dsh/`（Harness home），不按 XDG 拆分；可重建的数据放 `cache/`。
- Electron 的 `userData` 只放外壳自己的东西：外壳设置、快捷键、语言缓存。它的规则是"归属跟着运行时依赖走"：外壳在后端启动前或后端不可用时要用的配置，才归外壳。
- 卸载只删 `userData`，不碰 `~/.dsh/`。
- 全局规则读 `~/.dsh/AGENTS.md` 和 `~/.agents/AGENTS.md`；项目规则从 git 根读到当前目录，每层读 `AGENTS.md`、`CLAUDE.md` 和各自的 `.local.md`。

和它不一样的地方：

| | DeepSeek Harness | ActSpace |
|---|---|---|
| 设置和模型配置 | 写在 profile 的插件配置里 | 一个 `settings.json` |
| skill 来源 | 不读 `.claude/skills` | 读，项目级和用户级都读 |
| 开发版 | 每个仓库各自一套目录，不复制正式配置 | 所有 worktree 共用 `~/.actspace-dev/`，初始化时不复制服务配置和密钥 |
| 桌面端日志 | `~/Library/Logs/` | 桌面端目录的 `logs/` |
