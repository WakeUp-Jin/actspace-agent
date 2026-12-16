# @actspace/engine-runner

外部引擎运行器：用驱动跑一轮引擎会话，把事件写进会话日志。设计见[外部引擎 Agent](../../../docs/design-docs/多智能体协作/agent-space-外部引擎Agent.md)。

公开入口：`runEngineTurn`（一轮）、`createEngineChildLoop`（把一轮包成子智能体管理器要的四个方法：跑一轮、中止、等空闲、停下）、`buildEnginePrompt`、引擎记录免审批读的登记（`registerEngineRecord`、`canReadEngineRecord`、`clearEngineRecords`）、`engineSessionOf`、输出截断（`OUTPUT_LIMIT`、`truncateOutput`）。

| 文件 | 内容 |
| --- | --- |
| `turn.ts` | 一轮的主流程：取输入、启动驱动、按步写日志、截断、两步之间取信箱和插入、停止（`interrupt`，2 秒后 `close`）、作废口令 |
| `child-loop.ts` | 插件形式的子会话适配 |
| `approval.ts` | 审批：先写 `tool/call` 再走审批通道；插件形式的审批卡挂在派任务的主会话上 |
| `prompt.ts` | 取 `tool-space` 导出的角色文字和命令手册；看板通知内容变了才给；「给过什么」的记录（`createEnginePromptState`）由调用方的插件持有，不放在模块里 |
| `record-paths.ts` | 引擎记录文件按精确路径免审批读的登记表，只在内存里 |
| `state.ts` | 外部会话编号和记录路径：写在 `request/header` 的 `engine` 字段里，续接时读回 |
| `format.ts` | 工具名清洗、摘要、输出截断到 2000 字并写「（输出已截断，只留前 2000 字）」 |

实时通道和 `AgentLoop` 发同一套收尾信号：工具结果写进日志后发 `tool-finished`（停止时是 `aborted`），`turn/end` 写完后发 `run-state` 的 `completed` / `aborted` / `failed`；桌面端靠它们把工具行和运行状态从「运行中」收尾，缺了就会一直停着。

引擎重启后可能从头编号。写入日志前，用 Journal 已有的校验索引和本轮已分配的编号检查重复。撞号时加本轮编号前 8 位做前缀，前缀仍冲突时改用新 UUID。引擎回包和记录文件定位仍使用原始编号。该检查不扫描历史日志。

验证：`pnpm --filter @actspace/engine-runner typecheck`、`pnpm --filter @actspace/engine-runner test`。
