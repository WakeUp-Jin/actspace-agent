---
name: actspace-docs
description: "按 Space ID 定位会话、排查历史工具报错，或用户要求新增、修改、删除 ActSpace 的插件（包括停用或替换内置插件），或者要改发给模型的提示词、工具说明、Skill、规则，或者问 Harness 自身怎么工作时使用：插件包怎么写、上下文文件怎么写、能 import 什么、改动什么时候生效、提交失败怎么排查、改坏了怎么恢复。加载它不等于获得修改授权。"
---

# ActSpace 文档

ActSpace 的后端由插件组成。Agent 可以像开发者一样新增、修改、删除插件，也可以停用或替换任何一个内置插件。发给模型的文字（系统提示词、工具说明、Skill、规则等）不用写代码，在插件包里放上下文文件就能追加或覆盖。这个 skill 是插件编写和上下文修改的权威文档，内容和当前版本一致。

## 什么时候用

- 用户给出 Space ID（`spc_` 开头）要排查历史会话时，按 `references/locate.md` 查会话映射。
- 用户要求新增、修改、删除插件，或者停用、替换某个内置插件。
- 用户要求改模型看到的文字：系统提示词、工具说明、Skill、全局规则、压缩摘要等辅助提示词、对话里的固定文本。
- 用户问 Harness 自身怎么工作：有哪些插件、谁依赖谁、某个行为是哪个插件做的。

用户只是想要一个普通的文件、脚本或网页，不是要改 ActSpace 自己，就不用这个 skill。

## 加载不等于获得修改授权

加载这个 skill 不等于获得修改授权。只在用户要求改动，或执行用户已开启的 Harness 工程师任务时，才使用修改工具。

用户只是提问、要方案或要评审时，只读：用 `harness_inspect` 和读文档、读源码副本，把结论告诉用户，不开始修改。上线前还要由用户批准。

这些工具只在 Agent 模式下可用。子智能体没有它们。

## 五个工具

| 工具 | 作用 | 审批 |
|---|---|---|
| `harness_inspect` | 查询现在运行成什么样：插件树、路径、进行中的修改、历史，以及发给模型的文本条目和常驻用量（`query: "context"`） | 不需要，只读 |
| `plugin_edit_start` | 登记改动，返回仓库、分支名、worktree 路径和 Agent 目录 | 不需要 |
| `plugin_edit_copy` | 把内置插件或公共插件包复制到已建好的 worktree | 不需要 |
| `plugin_edit_submit` | 为分支上已提交的改动申请上线。`summary` 是标题，只写改了什么，最长 40 个字符。问题和原因写进 `reason` | 用户批准后才能上线 |
| `plugin_edit_discard` | 放弃改动，写明原因并归档 | 不需要 |

怎么开始见 `references/workflow.md`。

## 查事实的顺序

1. 先 `harness_inspect`。它回答现在实际运行成什么样：哪些插件在运行、谁依赖谁、改它之后何时生效、路径在哪。
2. 再读这里的文档和内置插件的源码副本。路径都由 `harness_inspect` 的 `runtime` 给出，见 `references/locate.md`。
3. 都查不到，就说明哪一点没有核实。不要凭记忆回答，也不要为了查到答案去改仓库。

## 路由表：做什么，读哪个文件

文件都在这个 skill 的目录里，用文件读取工具读。表是完整的列表，不用枚举目录。

| 做什么 | 读 |
|---|---|
| 按 Space ID 查协调 Agent、成员会话和工具结果 | `references/locate.md` |
| 找仓库、文档、内置插件源码副本、类型声明 | `references/locate.md` |
| 登记改动，找到仓库规矩 | `references/workflow.md` |
| 改提示词、工具说明、Skill、规则；对文本追加或覆盖；包里带 Skill | `references/context.md` |
| 写插件包：`package.json`、`patch.yml`、`manifest.json`、入口；能 import 什么 | `references/bundle.md` |
| 写 `harness.yml` 和 `patch.yml`：insert、replace、disable、config | `references/composition.md` |
| 选扩展点，决定状态放哪，清理函数怎么写 | `references/extension-points.md` |
| 写一个工具定义 | `references/tool-design.md` |
| 给插件加配置 | `references/configuration.md` |
| 修改、替换、停用内置插件 | `references/modify-builtin.md` |
| 插件之间怎么往来：服务、普通数据、不用 `instanceof` | `references/decoupling.md` |
| 提交失败、加载失败、改坏了 | `references/recovery.md` |
| 提交成功后确认插件真的起来了，或者确认文本改动生效了 | `references/verification.md` |
| 查某个函数、类型的签名，来自哪个包 | `references/api/` |
| 查某个内置插件做什么、提供和依赖哪些服务、谁依赖它 | `references/plugins/index.md` |
| 从一个能用的插件包开始写 | `templates/tool-bundle/` |

## 几条总是成立的规则

- 拒绝或放弃后，分支和 worktree 会删除。用 `harness_inspect` 的 `history` 查归档引用和理由。
- 检查或加载失败时，旧插件继续运行。读 `failures`，按仓库规矩修正后再申请。
- 提交结果的 `application` 和 `effective` 是依据，不看日志。`effective` 是 `idle` 时，这一轮里用不到新行为，结果会写回这个会话；告诉用户发下一条消息后再验证。只改上下文文件的修改固定是 `idle`。
- 这一版不安装 npm 依赖，不安装别人的插件包，配置里不能放密钥。
- 代码在应用进程里运行，没有隔离。写之前想清楚它能做什么。
- 没有"不能改的插件"。某个插件改不了，说明它和别的模块缠在一起，告诉用户，不要说成限制。
