/** Registered alongside the Space role texts; also returned by meta.skill. */
export const COMMAND_MANUAL = `# actspace 命令
这些命令操作你所在的 Space。身份来自 ACTSPACE_TOKEN，不能指定发信人。归档的 Space 拒绝操作。
成功时标准输出为 JSON，退出码 0；失败时标准错误为「错误码: 原因」，退出码 1；用法错误为 2；连不上 ActSpace 为 3。
正文省略或为 - 时从标准输入读取。含空格的正文和参数请加引号。

actspace space message --to <成员> [--to <成员>…] [<正文>]
成员填 id、唯一名字或 coordinator。输出消息回执（messageId）。
例：actspace space message --to coordinator "已完成，请检查报告"
例：cat report.md | actspace space message --to coordinator -

actspace space board [--under <任务编号> [--depth 1-3]] [--task <任务编号>] [--assignee <成员>] [--status <状态>] [--limit <条数>] [--cursor <游标>] [--section tasks|notices|all]
任务是一棵树：任务下面可以有子任务，有子任务的任务带 progress（做完、总数、卡住），它的状态是从下面的任务算出来的。
不带参数：输出第一层的任务（tasks）、整块看板各状态的任务数（summary）、你名下没做完的任务（mine）和通知（notices）。
--under 读一条任务下面的子任务，--depth 是往下几层（默认 1）。--task 读一条任务的全部内容，包括具体要求（detail）和各级上级（path）。
--assignee、--status 在整棵树里找任务。这三种读法一次只用一种。列表里的任务不带 detail。
一次最多 --limit 条（默认 50，最多 200）；还有更多时输出 nextCursor，用 --cursor 读下一页。
状态：planned（待派）、assigned、in-progress、done、blocked、cancelled。
例：actspace space board
例：actspace space board --under T4
例：actspace space board --task T6
例：actspace space board --assignee Coder --status assigned

actspace space board update-task <任务编号> [--status <状态>] [--note <进展>]
只能改分给自己的任务，只能改状态和进展。输出更新后的任务。
例：actspace space board update-task T1 --status done --note "报告已交付"

actspace space board post-notice [<正文>]
发布公共通知，不叫醒成员。输出通知（id、text、author、createdAt）。
例：actspace space board post-notice "接口已经定稿"

actspace space board withdraw-notice <通知编号>
只能撤回自己发的通知。输出撤回后的通知（含 withdrawnAt）。
例：actspace space board withdraw-notice N1

actspace space present <文件> [--description <说明>]
文件必须存在，相对路径从你这条会话的工作目录解析。输出 {deliveryId, path}，交付会出现在 Space 的库里。
例：actspace space present ./report.md --description "验收报告"

actspace --skill
打印本手册。无需成员口令。
例：actspace --skill

actspace --version
本地打印版本号，不连接 ActSpace。
例：actspace --version`;
