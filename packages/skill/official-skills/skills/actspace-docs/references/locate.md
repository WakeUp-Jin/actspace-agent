# 找仓库、文档和源码副本

什么时候读：拿到 Space ID 要定位会话，或要读写插件的源码、要读内置插件或内部包的源码、要查类型声明，但不知道文件在哪。

## 先问 Host

不要猜路径。调用 `harness_inspect`，参数 `{ "query": "runtime" }`。返回的 `paths` 里有：

| 字段 | 是什么 | 你能做什么 |
|---|---|---|
| `home` | Harness 的根目录，一般是 `~/.actspace/harness/` | 只是上级目录 |
| `repo` | 插件仓库，检出 `main` | 读文件，在这里开分支和 worktree |
| `worktrees` | 进行中的修改，每个修改一个子目录 | 自己的 worktree 可读、可写、可删 |
| `docs` | 这个 skill 的目录 | 只读 |
| `sources` | 内置插件的源码副本 | 只读 |
| `types` | 类型声明，提交时的类型检查用它 | 只读 |

不带参数调用 `harness_inspect` 返回概览，里面也有文档位置。

## 按 Space ID 找本机会话

桌面端左栏右键空间，选「复制 Space ID」。确认 ID 符合 `^spc_[A-Za-z0-9_-]{1,120}$`。只查用户指定的空间和相关会话。

1. 确认运行该 Space 的 Host 主目录。默认是 `~/.actspace`，开发版通常是 `~/.actspace-dev`，自定义目录以该 Host 的配置为准。使用默认 Harness 布局时，主目录是上表 `paths.home` 的父目录。不要用工作区目录代替主目录。
2. 读取主目录下的 `spaces/<Space ID>/space.json`，核对 `id` 和 `name`。`coordinator.sessionId` 对应协调 Agent，`members[]` 里用 `agentId` 对应本机成员的 `sessionId`。已移出的成员查 `removedMembers[]` 的快照。远程成员的完整记录在执行端。
3. 在同一主目录的 `sessions/<sessionId>/` 下，先按时间、命令或回复片段定位 `transcript.md`，再查 `journal.jsonl`。用 `data.callId` 配对 `tool/call` 和 `tool/result`，核对状态、错误和后续重试。空间目录里的 `messages.jsonl` 只记录通信索引和预览。
4. 缺文件或无权限就说明缺哪一项。排查时只读，引用必要的脱敏片段，不转发整份日志，也不重跑历史命令。

## 仓库里有什么

```
repo/
  AGENTS.md              仓库导航
  docs/                  仓库规矩、设计规范、执行计划
  scripts/check.sh       检查脚本
  agents/<agentId>/      这个 Agent 的 harness.yml 和 context/
  bundles/<包名>/        一个文件夹就是一个插件包
worktrees/<key>/         和 repo 一样的结构，是这次修改的工作副本
```

- 只在自己的 worktree 里写。不要直接改 `repo/`。
- 分支名和 worktree 路径用 `plugin_edit_start` 返回的值。
- 要看别人写过什么，读 `repo/bundles/`；要看某次提交改了什么，用 `harness_inspect` 的 `history` 查 `ref`，再用 `git show` 读。

## 内置插件的源码副本

`sources/<条目 id>/` 是一个内置插件的源码，随应用发布，包括 Harness 插件和 Host 插件。

- 目录名是插件目录里的条目 id，和 `patch.yml` 里 `replace` 的 `target` 写法一样，例如 `filesystem-read`。
- 目录里的相对路径和源码包里一样，例如 `src/plugin.ts`。
- `source.json` 记着：插件 id、版本、包名、入口文件、文件清单、哈希。
- 想知道有哪些条目：`harness_inspect` 的 `plugins`；或者读 `references/plugins/index.md`。
- 某个插件的源码位置：`harness_inspect` 的 `plugins` 带上 `plugin`，看返回的 `sourceLocation`。

想改一个内置插件，不要自己抄文件。建好 worktree 后用 `plugin_edit_copy`。见 `modify-builtin.md`。

## 内部包的源码

内置插件用到的内部包，源码在和 `sources` 同一个父目录下的 `package-sources/<包名>/`，里面是 `package.json` 和非测试的 `src/`。例如工具运行时的钩子类型在 `package-sources/@actspace/tool-runtime/src/hooks.ts`。

- 用来读实现、读类型的定义。
- 内部包没有稳定承诺，应用升级后可能变化。新写的插件优先用 `@actspace/plugin-sdk`。

## 类型声明

`types/` 里有 SDK、内部包、Node 和语言标准库的类型声明，`tsconfig.json` 是提交时类型检查用的配置。类型错误指到你没见过的类型时，来这里读它的定义。

## 能读什么、写什么

| 位置 | 文件工具 | 命令行 |
|---|---|---|
| 本会话登记的 worktree | 读写、删除免范围审批 | 可作为工作目录，可写 |
| `repo/` | 只读 | 可作为工作目录，不能改 `main` 的检出文件 |
| 源码副本和类型声明 | 只读 | 只读 |
| `.git` | 不能写或删 | 登记期间可写仓库的 `.git`，不含 `hooks` 和 `config` |

命令沿用工作区的审批规则。评估期间保留登记，上线、拒绝或放弃后收回。

## 路径对不上时

- `harness_inspect` 没返回 `docs`：说明文档位置这次没有接上。直接按你加载这个 skill 时报告的目录读，并在回答里说明。
- `repo/` 还不存在：第一次 `plugin_edit_start` 时 Host 会建好。
- 本机没有 git：`plugin_edit_start` 会报错并说明原因。已批准的插件不受影响，仍会正常加载。
