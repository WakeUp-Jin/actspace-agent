# 修改流程

什么时候读：用户要求改插件，或者要改发给模型的文字（提示词、工具说明、Skill、规则），你要开始动手，或者提交之后不知道结果该怎么处理。

## 四个工具怎么配合

```
harness_inspect          先看现状：有哪些插件，有没有进行中的修改
plugin_edit_start        开始修改，拿到 worktree 路径
（文件工具写代码）        只在 worktree 里写
plugin_edit_submit       提交：检查 → 审批 → 构建 → 生效 → 合并
读结果 → 改 → 再提交     失败时 main 不变，worktree 保留
plugin_edit_discard      不要了就放弃
```

### 0. 先想清楚改哪一种

要解决的问题，先判断是文字能解决，还是要写代码：

- 模型有能力做，但不知道该怎么做、什么时候做：改文字（Skill、工具说明、系统提示词）。只放上下文文件，不写代码，见 `context.md`。
- 模型缺一种能力：写工具插件。
- 规则必须由代码保证，不能靠模型自觉：写辅助插件。

能用文字解决的，不写代码。文字改动同样走下面的流程，工具和审批都一样。

### 1. 先看现状

- `harness_inspect` 的 `edits`：有没有同名或相关的修改在进行，有没有修改在等待空闲或等待重启（还有 `harnessUsers`：现在有几个在使用 Harness）。有修改在等待时，别的修改可以写，但要等它生效才能提交。
- `harness_inspect` 的 `plugins`：要改的插件现在是什么状态、谁依赖它、改它之后何时生效。
- 要停用或替换一个插件之前，先看它的 `dependents`。
- 要改文字：`harness_inspect` 的 `context`（`entry` 填要改的条目 id 或前缀）。看默认文本、别的包有没有改过、常驻用量还剩多少。见 `context.md`。

### 2. 开始修改

`plugin_edit_start`：

| 参数 | 说明 |
|---|---|
| `name` | 修改名。小写字母、数字、连字符，最长 40 个字符。同时是分支名和 worktree 文件夹名 |
| `purpose` | 这次修改要解决什么。会显示在审批卡上，也写进提交信息。写清楚 |
| `copy` | 可选。要复制出来改的内置插件条目 id，可以多个 |
| `bundle` | 可选。复制到哪个插件包，默认用修改名 |
| `revert` | 可选。要回滚的提交 id，从 `harness_inspect` 的 `history` 里取 |

返回：worktree 路径、基于的提交、复制了哪些文件、一句下一步提示。

- 同名的修改已经存在时，返回它的现状，不重复创建。这时带上 `copy`，Host 把还没复制的插件补进去，不覆盖已有的文件夹。
- 改自己以前写的插件包：不带 `copy`，worktree 里就是 `main` 的完整内容，直接改。
- 新增插件包：不带 `copy`，自己建文件夹。结构见 `bundle.md`。

### 3. 写代码

- 只在 worktree 里写。结构、写法、能 import 什么见 `bundle.md`、`composition.md`、`extension-points.md`。
- 新建的插件包，要把包名写进 `harness.yml` 的 `bundles`，才会启用。`copy` 复制出来的包 Host 已经写好。
- 删除一个插件包：删掉文件夹，并把它从 `harness.yml` 的 `bundles` 去掉。只想停用：从 `bundles` 去掉，保留文件夹。
- 不确定的写法，从 `templates/tool-bundle/` 开始。
- 只改文字：包里只放 `context/` 下的文件，`patch.yml` 写 `[]`，不写 `plugins/`。文件怎么写、怎么追加或覆盖见 `context.md`。覆盖要带 `base`，从 `harness_inspect` 的 `context` 查询里抄。

### 4. 提交

`plugin_edit_submit`，参数：

| 参数 | 说明 |
|---|---|
| `name` | 修改名 |
| `summary` | 一句话说明改了什么，写进提交信息 |
| `reason` | 可选。为什么要改：用户的要求，或者发现了什么问题。写进审批卡和提交记录 |
| `evidence` | 可选。依据：一组 `{ text, sessionId }`，说明哪个会话里出现了什么 |
| `replay` | 可选。被动修改用：发现问题的会话 id，最多 3 个。Host 把这些会话的第一条消息在当前版本和候选版本上各回放一遍，比较问题还在不在 |

主动修改（用户直接要求）只要 `name` 和 `summary`；被动修改（Harness 工程师发现问题后提交）把 `reason`、`evidence`、`replay` 写全，用户在审批卡上要靠它们判断。

Host 依次做：提交 worktree、和 `main` 同步、检查、请用户审批一次、构建、生效、合并。任何一步不通过就停在那里，`main` 不变，旧插件继续运行。

审批只有"批准"和"拒绝"。用户看到的是目的、改动摘要、什么时候生效、需要的 Host 能力、文件清单和 diff。

### 5. 读结果

以结果里的 `application` 为准。每种结果都带一句 `nextStep`。

| `application` | 含义 | 你接下来做什么 |
|---|---|---|
| `applied` | 已通过，已合并 | 看 `effective`，见下表。然后按 `verification.md` 确认 |
| `pending-idle` | 已批准，等进行中的对话都结束后生效，还没合并 | 这一轮里用不到新行为。告诉用户：已批准，空闲后生效，发下一条消息后再验证。结果会写回这个会话，下一轮开始时读到。生效前别提交别的修改 |
| `restart-required` | 已批准，等待重启，还没合并 | 告诉用户要重启（审批卡和设置页有"立即重启"）。结果列出涉及的 Host 插件。重启前别提交别的修改。重启后的结果会写回这个会话，也能用 `harness_inspect` 的 `edits` 查 |
| `conflict` | 和 `main` 有冲突 | `conflicts` 列出冲突文件。冲突标记留在 worktree 的文件里。解决后重新提交 |
| `check-failed` | 检查不通过 | 没有弹审批。逐条读 `failures`，改了再提交 |
| `rejected` | 用户拒绝 | 读 `nextStep` 里用户写的理由。按意见改了再提交，或者放弃 |
| `build-failed` | 编译失败 | 读编译错误的文件和行号，改了再提交 |
| `load-failed` | 加载失败，旧版本继续运行 | 读 `failures` 里的插件和错误，通常是 `apply` 抛了错。改了再提交 |

每条 `failures` 有：阶段（`stage`）、插件、文件:行:列、消息、Host 的判断、下一步。每个阶段的含义和修法见 `recovery.md`。

### `applied` 之后看 `effective`

| `effective` | 什么时候生效 | 你该做什么 |
|---|---|---|
| `next-step` | 这一轮的下一步 | 下一步工具清单里就有新工具。可以在这一轮里验证 |
| `idle` | 没有对话在运行的时候 | 这一轮里用不到新行为。告诉用户：等对话都结束后生效，发下一条消息后再试，并说明预期看到什么。`application` 是 `pending-idle` 时修改还没生效；是 `applied` 时当场换好了 |
| `restart` | 重启应用后 | 对应 `application` 是 `restart-required` |

一次修改涉及几类插件时，按最慢的那一类生效。判断规则见 `modify-builtin.md`。只改上下文文件的修改固定是 `idle`：对话中途换文字，同一个任务前后的规则就不一样了。

### 6. 失败了接着改

- 失败时 worktree 还在。改了文件直接再 `plugin_edit_submit`，不用重新开始。
- 同一个错误改了两次还不过，停下来，把错误和你的判断告诉用户，不要硬凑。
- 不要把出问题的功能删掉再说"已完成"。
- 不要了：`plugin_edit_discard`，参数 `name` 和 `reason`。Host 把内容存成归档引用再删除 worktree。`harness_inspect` 的 `history` 里能查到被放弃的修改。

## 其它情形

- 回滚：`plugin_edit_start` 带 `revert`。Host 建好 worktree 后把那次提交反向应用进去，之后照常提交，结果是 `main` 上多一条"回滚"提交。
- 会话在审批期间被停止：按拒绝处理，修改还在，可以再次提交。
- 提交后应用在合并前退出：下次启动加载的仍是旧的已批准提交，worktree 还在，重新提交即可。
- 两个修改同时进行：先提交的先合并，后提交的在同步这一步把新的 `main` 合进来，有冲突就返回 `conflict`。
