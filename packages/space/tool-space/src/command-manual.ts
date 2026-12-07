/** Registered alongside the Space role texts; also returned by meta.skill. */
export const COMMAND_MANUAL = `# actspace 命令
这些命令操作你所在的 Space。身份来自 ACTSPACE_TOKEN，不能指定发信人。归档的 Space 拒绝操作。
成功时标准输出为 JSON，退出码 0；失败时标准错误为「错误码: 原因」，退出码 1；用法错误为 2；连不上 ActSpace 为 3。
正文省略或为 - 时从标准输入读取。含空格的正文和参数请加引号。

actspace space message --to <成员> [--to <成员>…] [<正文>]
成员填 id、唯一名字或 coordinator。输出消息回执（messageId）。
例：actspace space message --to coordinator "已完成，请检查报告"
例：cat report.md | actspace space message --to coordinator -

actspace space board [--section tasks|notices|all] [--assignee <成员>] [--status <状态>]
默认 all。输出 version、tasks 和/或 notices。状态：assigned、in-progress、done、blocked、cancelled。
例：actspace space board --section tasks --assignee Coder --status assigned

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
