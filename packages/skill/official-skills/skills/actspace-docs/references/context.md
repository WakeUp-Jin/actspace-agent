# 改提示词、工具说明、Skill 和规则

什么时候读：要改发给模型的文字，包括系统提示词、工具说明、Skill、全局规则、压缩摘要和会话标题这类辅助提示词，以及对话里的固定文本。

这类修改不写代码。在插件包里放几个 Markdown 文件，对某一段文本追加一句话，或者整段换掉；包里还可以带 Skill。它走和代码修改一样的流程（`workflow.md`），不需要新的工具。

## 先想清楚改哪一种

| 改动种类 | 改的是什么 | 什么时候选 |
|---|---|---|
| 上下文改动 | 文本：本页讲的上下文文件、Skill | 模型有能力做，但不知道该怎么做、什么时候做 |
| 工具插件 | 代码：增加或修改一个工具 | 模型缺一种能力 |
| 辅助插件 | 代码：不直接给模型用，改的是 Harness 的行为 | 规则必须由代码保证，不能靠模型自觉；或者要给别的改动提供数据 |

能用上下文改动解决的，不写代码。上下文改动里按这个顺序考虑，前面的能解决就不用后面的：

1. **Skill**：只在某类任务里有用的做法和知识。不占常驻长度。
2. **工具说明**：模型用错了某个工具，或者不知道什么时候该用它。
3. **系统提示词**：每个任务都适用的规则。
4. **辅助提示词和固定文本**：压缩摘要、会话标题、自动审批、输出截断提示等。问题出在这些环节时才改。

## 先查后改

改任何文本之前，先看它现在是什么。`harness_inspect`，参数 `query: "context"`：

| 调用 | 返回 |
|---|---|
| 不带 `entry` | `resident`（常驻用量：已用、上限）、`warnings`（需要处理的提醒）、`groups`（全部文本条目，按 `system`、`tool`、`skills`、`prompt`、`message` 分组）。每个条目有 id、默认文本的长度、是否常驻、被哪些包追加、被哪个包覆盖、提醒 |
| `entry` 填前缀，例如 `tool/` | 同上，只列这个前缀下的条目 |
| `entry` 填完整的 id，例如 `tool/read_file/description` | 在 `entry` 字段里返回：`defaultText`（默认文本）、`defaultDigest`（它的摘要，写覆盖时填进 `base`）、`variables`（可用的变量）、`contributions`（每个包的追加和覆盖，带 `active`）、`finalText`（应用了全部追加和覆盖之后模型看到的样子）、`warnings` |

- id 以这个查询为准，不要凭记忆写。条目随着启用的工具和插件变化。
- 只有已加载的工具有条目。默认关闭、没启用的工具没有，要先启用它。
- 别的包可能已经改过这个条目。先看 `contributions`：已经有包覆盖它的话，你只能追加，或者去改那个包里的文件。
- 同时看 `resident`：常驻文本有总长度上限，见下面「常驻长度」。

## 文本条目

每一段发给模型的文本是一个条目，id 由分类前缀加名字组成，用 `/` 分隔。id 同时就是文件在 `context/` 下的路径。

| 分类 | id 的形式 | 例子 | 常驻 |
|---|---|---|---|
| 系统提示段 | `system/<段 id>` | `system/core/identity`、`system/core/safety`、`system/core/output-choice`、`system/core/scripting`、`system/chat/identity` | 是 |
| 全局规则 | `system/host/user-instructions`、`system/host/shared-user-instructions` | 用户的 `<主目录>/AGENTS.md`、`~/.agents/AGENTS.md` | 是 |
| 工具说明 | `tool/<工具名>/description` | `tool/read_file/description` | 是 |
| 工具的参数说明 | `tool/<工具名>/params/<参数名>` | `tool/read_file/params/offset`；嵌套参数用点连接，例如 `tool/present/params/files.path` | 是 |
| Skill | `skills/<Skill 的 id>` | `skills/review-pr` | 只有描述算 |
| 辅助请求的提示词 | `prompt/<功能>/<名字>` | `prompt/compaction/template`、`prompt/session-title`、`prompt/auto-review/policy` | 否 |
| 写进对话的固定文本 | `message/<功能>/<名字>` | `message/tool-output/truncated-by-window`、`message/subagent/agent-finished` | 否 |

不是文本条目的：

- 项目里的规则文件和项目里的 Skill。它们属于项目，跟着项目仓库走；指向它们的上下文文件会被检查拒绝。
- 工具的名字和参数结构。改了调用就变了，要改工具插件的代码。
- 报错文字（参数校验失败、审批被中止等），它们是诊断信息，跟着具体错误变。
- 包在文本外面加的结构标签，例如 `<side-chat …>`。标签里面的正文可以改，标签由代码加。

## 文件放在哪里，怎么写

```
bundles/<包名>/
  package.json
  patch.yml                     只有上下文文件时写 []
  context/
    system.md                   这个包自己的一段系统提示词（只能追加）
    system/core/safety.md       对 system/core/safety 的追加或覆盖
    tool/read_file/description.md
    tool/read_file/params/offset.md
    prompt/compaction/template.md
    message/tool-output/truncated-by-window.md
    skills/review-pr/SKILL.md   这个包带的 Skill
```

- 文件路径去掉 `context/` 和 `.md`，就是它要改的条目的 id。
- 一个包对一个条目只写一个文件。
- 对不上任何条目的文件，检查不通过，错误里会列出名字相近的 id，写错名字不会被悄悄忽略。
- 一个包可以只有 `context/`，没有 `plugins/`。`package.json` 和 `patch.yml` 照常要有，`patch.yml` 写 `[]`。包名要写进 `harness.yml` 的 `bundles`，才会启用（见 `bundle.md`）。

每个文件开头是一段用 `---` 包起来的头部，后面全部是文本，原样使用，不做任何格式转换。

追加：

```markdown
---
mode: append
---
When a file is longer than 2000 lines, read it in ranges of at most 500 lines.
```

覆盖：

```markdown
---
mode: replace
base: 3f9a1c2b7d10
---
Read a line range from a workspace file. Always pass offset and limit; never read a whole file longer than 2000 lines in one call.
```

| 头部字段 | 说明 |
|---|---|
| `mode` | 必填，`append` 或 `replace` |
| `base` | 只有覆盖时必填：被覆盖的默认文本的摘要（12 位小写十六进制），从 `harness_inspect` 的 `context` 查询里抄 `defaultDigest` |

追加的文字用被追加条目默认文本的语言写：工具说明是英文就写英文，`message/plugin-edit/…` 是中文就写中文。

### 追加和覆盖怎么应用

对一个条目，最终文本按这个顺序得到：

1. 取默认文本。
2. 如果有一个包覆盖了它，换成那个包的文本。
3. 把各个包的追加依次接在后面，每条追加之间空一行。顺序按 `harness.yml` 里 `bundles` 的顺序。

规则：

- **优先追加。** 默认文本变了，追加的内容仍然接在后面；覆盖会把默认文本整段换掉，默认文本以后变了，覆盖就可能过时。默认文本本身有错，或者互相矛盾时才覆盖。
- **一个条目只能被一个包覆盖。** 已经有包覆盖它时，检查不通过，错误里写明是哪个包。要改就改那个包里的文件，或者把你的文件改成追加。
- **`base` 必须等于现在默认文本的摘要。** 只检查这次修改新增或改动的覆盖文件。不相等时，错误里会给出现在的默认文本和摘要。这保证你写覆盖之前看过现在的原文。
- **覆盖成空。** 系统提示段：这一段不发给模型。工具说明和参数说明：检查不通过。
- **变量。** 有些条目的文本里有由代码填的部分，写成 `{{名字}}`。可用的变量在 `harness_inspect` 的 `variables` 里。用了没声明的变量，检查不通过；覆盖时少用了某个变量不算错，会给一条提醒，不是有意去掉的话把它加回去。
- **规则段。** 全局规则这种段，内容是「标题加正文」，只对正文追加或覆盖，标题保留。
- **只有系统提示段能写 `context/system.md`。** 它是这个包自己的一段系统提示词，只能追加，放在系统提示词最后，条目 id 是 `system/bundle/<包名>`。整个系统提示词不能被一个文件覆盖；要改现有的段，覆盖那一段。
- **全局生效。** 主会话、子智能体、侧边对话、Chat 模式、Harness 工程师自己的会话，用同一份。
- **包被停用，它的上下文文件全部不再应用**，默认文本自动恢复。

### 不要动的地方

有些文本里有程序要识别的固定写法。覆盖或追加之前读一遍默认文本，别破坏它：

- `message/plugin-edit/submit`（提交结果的模板）的第一行是 `修改名：{{name}}`。会话里的审批卡靠这一行认出这条结果属于哪次修改，这一行不能改，变量也不能少。
- `prompt/replay-judge`（会话回放的判定提示词）要求模型回答 JSON，`choice` 只能是 `甲更好`、`乙更好`、`没看出区别`。程序按这三个值解析，改措辞可以，改这个回答格式不行。

## 常驻长度

系统提示段、工具说明、参数说明和 Skill 的描述每个请求都带，叫常驻文本。写多了，占上下文窗口，也冲淡真正重要的规则，所以所有启用的包带来的常驻文本有总长度上限，默认 8000 字符。作为参照：内置系统提示词约 3000 字符，工具说明约 9000 字符。

| 改动 | 计入（字符） |
|---|---|
| 对系统提示段、工具说明、参数说明的追加 | 追加文本的长度 |
| 对它们的覆盖 | 新文本长度减默认文本长度。改短了是负数，可以腾出额度 |
| 包自己的 `context/system.md` | 全长 |
| 包带的 Skill 的描述 | 描述的长度 |
| Skill 正文、辅助提示词、对话里的固定文本、只在特殊会话里出现的段（侧边对话、Harness 工程师等） | 不计 |

超过时检查不通过，错误里写明三个数字：现在已用多少、上限多少、这次要增加多少。两条出路：

- 把只在某些任务里有用的内容改写成 Skill。
- 把已有的常驻文本改短或删掉。可以覆盖一段来腾额度，覆盖变短的部分算负数。

上限是 `context-files` 插件的配置 `residentLimit`，可以在 `harness.yml` 的 `overrides` 里改：`- config: { target: context-files, config: { residentLimit: 12000 } }`。先想想能不能改短，再决定要不要提高上限。

一次修改里新写了一个工具，又给它的说明追加了文字时，这部分在提交检查里不计入额度（检查时这个工具还没加载），生效以后才计，超额会有提醒。

## 包带 Skill

包可以带 Skill：`context/skills/<id>/SKILL.md`，旁边可以放这个 Skill 自己的参考文件和脚本。格式和现有的 Skill 完全一样：开头的头部里 `name` 和目录名相同，`description` 不能为空。

- **新增。** `id` 和现有的 Skill 都不同：多一个 Skill。
- **覆盖。** `id` 和一个现有的全局 Skill 或官方 Skill 相同：用包里的这一份整个替换。把原 Skill 的整个目录复制进包里再改，提交的 diff 就是改了什么。`SKILL.md` 的头部要加一行 `base`，是原 `SKILL.md` **整个文件**（包括头部）的摘要，用 `harness_inspect` 的 `context` 查询，`entry` 填 `skills/<id>`，抄 `defaultDigest`。
- **没有追加。** Skill 是一个目录，没有「接在后面」的位置。
- **项目里同名的 Skill 仍然优先**，包覆盖不了它。包里的 Skill 排在项目的 Skill 之后、全局 Skill 之前。
- 脚本和参考文件原样复制进产物，不当插件代码检查和构建。

## 三个例子

### 例一：给一个工具的说明追加一句话

用户说「读大文件时总是一次读完，把上下文占满了」。

1. 查现状：`harness_inspect`，`{ "query": "context", "entry": "tool/read_file/description" }`。看 `defaultText`、有没有别的包改过（`contributions`）、`resident` 还剩多少。
2. `plugin_edit_start`，`name` 填 `read-big-files`，`purpose` 写「读大文件时分段读」。进入插件仓库读 `AGENTS.md`，按仓库规矩建好 worktree。
3. 在自己的 worktree 里写四处：

   `agents/<agentId>/harness.yml`，把包名加进 `bundles`：

   ```yaml
   bundles:
     - read-big-files
   overrides: []
   ```

   `bundles/read-big-files/package.json`：

   ```json
   { "name": "read-big-files", "version": "0.1.0", "description": "读大文件时分段读", "type": "module" }
   ```

   `bundles/read-big-files/patch.yml`：

   ```yaml
   []
   ```

   `bundles/read-big-files/context/tool/read_file/description.md`：

   ```markdown
   ---
   mode: append
   ---
   When a file is longer than 2000 lines, read it in ranges of at most 500 lines.
   ```

4. 按插件仓库的规矩（`docs/REPO_COLLAB_GUIDE.md`）先提交，再检查。通过后用 `plugin_edit_submit` 申请上线。用户在审批卡上看到「追加文本 `tool/read_file/description`」和这句话，批准。
5. 这一轮对话结束后新文本生效（空闲后生效）。告诉用户发下一条消息后再验证，见 `verification.md`。

### 例二：覆盖一个系统提示段

只有默认文本本身有错或互相矛盾时才覆盖。比如 `system/core/output-choice` 里有一句要换掉。

1. 查：`{ "query": "context", "entry": "system/core/output-choice" }`。从 `entry` 里读 `defaultText`，抄下 `defaultDigest`，例如 `3f9a1c2b7d10`。
2. 开始修改，写 `bundles/<包名>/context/system/core/output-choice.md`：

   ```markdown
   ---
   mode: replace
   base: 3f9a1c2b7d10
   ---
   （把 defaultText 整段复制到这里，只改要改的那一句，其余原样保留）
   ```

3. 默认文本里有 `{{变量}}` 的，覆盖里要保留，例如 `system/core/scripting` 里的 `{{interpreter}}`。
4. 按仓库规矩先提交，再检查。`base` 和现在的默认文本对不上时，按错误里给出的默认文本和摘要修正，重新提交并检查。通过后申请上线。

覆盖以后默认文本又变了（应用升级、提供它的插件被改了），覆盖仍然生效，同时出现一条「基于旧版默认文本」的提醒，在 `harness_inspect` 的 `warnings` 里能看到。处理办法：读一遍新的默认文本，更新覆盖的内容和 `base`，或者删掉这个覆盖。

### 例三：包里带一个新 Skill

用户说「以后审 PR 按固定清单来」。清单只在审 PR 时有用，所以写成 Skill，不占常驻长度。

在上面例一的结构里，换成这个文件（包名、`harness.yml`、`package.json`、`patch.yml` 照例一写）：

`bundles/review-pr/context/skills/review-pr/SKILL.md`：

```markdown
---
name: review-pr
description: 审查 Pull Request 时使用：按固定清单检查改动，给出带文件和行号的意见。
---

# 审查 Pull Request

1. 先读 PR 描述，确认这次改动想解决什么。
2. 逐个文件读 diff，对照 checklist.md 里的清单。
3. 意见写成「文件:行号：问题，建议」，按严重程度排序。
```

同目录放 `checklist.md`，Skill 正文按路径读它。按仓库规矩先提交，再检查，通过后申请上线。生效后，这个 Skill 出现在每个请求的 Skill 目录里，只有一句描述计入常驻长度。已经有同名 Skill 的话，是覆盖，要带 `base`，见上面「包带 Skill」。

## 检查不通过怎么办

本地检查不通过，或 `plugin_edit_submit` 返回 `check-failed` 时，按文件、行列和错误消息定位。修正后按仓库规矩重新提交、检查。常见的：

| 消息大意 | 原因 | 怎么改 |
|---|---|---|
| 路径对不上任何文本条目 / 文本条目不存在 | 路径写错，或者条目没有（工具被停用、段被删除） | 看「名字相近的 id」；用 `harness_inspect` 的 `context` 确认现有的 id |
| 目标工具没有启用 | 只有已加载的工具有条目 | 先启用这个工具 |
| 指向项目里的规则 | 项目规则、项目 Skill 不在范围内 | 在项目仓库里改它们的文件 |
| 头部格式不对 / mode / 必须带 base | 文件开头的头部写错 | 照上面的写法：`mode` 是 `append` 或 `replace`，覆盖要写 `base` |
| `base` 和默认文本的摘要对不上 | 覆盖之前没看现在的原文，或者默认文本变了 | 读错误里给出的默认文本，更新内容，把 `base` 改成错误里给的摘要 |
| 已被包 X 覆盖 | 一个条目只能被一个包覆盖 | 改包 X 里的文件，或者把你的文件改成追加 |
| `context/system.md` 只能 append | 想用它覆盖整个系统提示词 | 覆盖对应的一段：`context/system/<段 id>.md` |
| 用了没有声明的变量 | 变量名写错，或者这个条目没有这个变量 | 用错误里列出的可用变量，或者删掉 |
| 工具说明和参数说明不能为空 | 覆盖成了空文本 | 写入说明文字；只有系统提示段可以覆盖成空 |
| 新写的工具只能追加 | 同一次修改新写的工具，它的说明不能覆盖 | 追加；要改默认说明，直接改工具的代码 |
| 常驻文本超过上限 | 已用 + 这次要加 > 上限 | 把只在某些任务里有用的内容改写成 Skill，或者把已有的常驻文本改短 |
| SKILL.md 的开头格式不对 | 头部缺失，`name` 和目录名不同，或者 `description` 是空的 | 照错误里写的改 |

不拦提交、只给提醒的：覆盖的 `base` 和现在的默认文本对不上（基于旧版默认文本）；覆盖的文本少用了默认文本里的某个变量。提醒会写在审批摘要里；生效以后在 `harness_inspect` 的 `warnings` 里也能看到。

## 什么时候生效

上下文修改固定是空闲后生效：对话中途换系统提示词和工具说明，同一个任务前后的规则就不一样了。一次修改里同时有代码时，取较慢的那一个。提交时已经没有对话在运行（例如在设置页开关插件包），当场生效。

停用包，或者回滚提交，默认文本自动恢复。上下文文本不会让加载失败：有问题的文件在检查时就被拦下；生效以后目标条目没了，就跳过这个文件并给一条提醒。

被动修改（Harness 工程师提交）可以在 `plugin_edit_submit` 里带 `replay`：发现问题的会话 id，最多 3 个，Host 会把这些会话的第一条消息在当前版本和候选版本上各跑一遍，比较问题还在不在。主动修改不用。
