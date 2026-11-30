# 找仓库、文档和源码副本

什么时候读：要读写插件的源码、要读内置插件或内部包的源码、要查类型声明，但不知道文件在哪。

## 先问 Host

不要猜路径。调用 `harness_inspect`，参数 `{ "query": "runtime" }`。返回的 `paths` 里有：

| 字段 | 是什么 | 你能做什么 |
|---|---|---|
| `home` | Harness 的根目录，一般是 `~/.actspace/harness/` | 只是上级目录 |
| `repo` | git 仓库。`main` 是已批准的版本 | 只读 |
| `worktrees` | 进行中的修改，每个修改一个子目录 | 自己的 worktree 可读、可写、可删 |
| `docs` | 这个 skill 的目录 | 只读 |
| `sources` | 内置插件的源码副本 | 只读 |
| `types` | 类型声明，提交时的类型检查用它 | 只读 |

不带参数调用 `harness_inspect` 返回概览，里面也有文档位置。

## 仓库里有什么

```
repo/
  AGENTS.md              这个仓库自己的规则
  harness.yml            启用哪些插件包，加上 profile 自己的覆盖
  bundles/<包名>/        一个文件夹就是一个插件包
worktrees/<修改名>/      和 repo 一样的结构，是这次修改的工作副本
```

- 只在自己的 worktree 里写。不要直接改 `repo/`。
- git 操作全部交给 Host。不要运行会改仓库的 git 命令。
- 要看别人写过什么，读 `repo/bundles/`；要看某次提交改了什么，用 `harness_inspect` 的 `history`。

## 内置插件的源码副本

`sources/<条目 id>/` 是一个内置插件的源码，随应用发布，包括 Harness 插件和 Host 插件。

- 目录名是插件目录里的条目 id，和 `patch.yml` 里 `replace` 的 `target` 写法一样，例如 `filesystem-read`。
- 目录里的相对路径和源码包里一样，例如 `src/plugin.ts`。
- `source.json` 记着：插件 id、版本、包名、入口文件、文件清单、哈希。
- 想知道有哪些条目：`harness_inspect` 的 `plugins`；或者读 `references/plugins/index.md`。
- 某个插件的源码位置：`harness_inspect` 的 `plugins` 带上 `plugin`，看返回的 `sourceLocation`。

想改一个内置插件，不要自己抄文件。开始修改时用 `copy`，Host 会原样复制。见 `modify-builtin.md`。

## 内部包的源码

内置插件用到的内部包，源码在和 `sources` 同一个父目录下的 `package-sources/<包名>/`，里面是 `package.json` 和非测试的 `src/`。例如工具运行时的钩子类型在 `package-sources/@actspace/tool-runtime/src/hooks.ts`。

- 用来读实现、读类型的定义。
- 内部包没有稳定承诺，应用升级后可能变化。新写的插件优先用 `@actspace/plugin-sdk`。

## 类型声明

`types/` 里有 SDK、内部包、Node 和语言标准库的类型声明，`tsconfig.json` 是提交时类型检查用的配置。类型错误指到你没见过的类型时，来这里读它的定义。

## 能读什么、写什么

| 位置 | 文件工具 | 命令行 |
|---|---|---|
| 自己的 worktree | 读、写、删都不单独审批 | 只读 |
| `repo/` | 只读，不单独审批 | 只读 |
| 源码副本和类型声明 | 只读，不单独审批 | 只读 |
| 任何 `.git` 路径 | 不能写 | 沙箱里不能写 |

worktree 里的写入不会生效，只有 `plugin_edit_submit` 通过之后才生效，所以写文件不用审批。

## 路径对不上时

- `harness_inspect` 没返回 `docs`：说明文档位置这次没有接上。直接按你加载这个 skill 时报告的目录读，并在回答里说明。
- `repo/` 还不存在：第一次 `plugin_edit_start` 时 Host 会建好。
- 本机没有 git：`plugin_edit_start` 会报错并说明原因。已批准的插件不受影响，仍会正常加载。
