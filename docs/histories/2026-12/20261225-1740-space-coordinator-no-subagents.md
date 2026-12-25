# 协调 Agent 不再有子智能体工具

## 用户诉求

Space 的协调 Agent 不应该再开子智能体：小的查找自己做，大的调查派给成员。

## 主要改动

- 协调 Agent 的工具清单里不再有 `agent`、`agent_fork`、`send_message`、`list_subagent_models`、`agent_codex`、`agent_claude_code`，按名字调用返回 `denied`。Worker Agent、普通会话和子会话不变。
- 做法沿用 `remote_hand`：`agent-factory` 建主 Agent 时按 Space 角色从 Agent form 里去掉三个子智能体插件的成员，工具清单和执行检查同时生效。后台任务工具与后台 Bash 共用，保留。
- 系统提示删掉「临时子智能体做只读检索」和「不要改派给子智能体」，改为小查找自己做、大调查派成员、不为一次查找新建成员。
- 两处对所有会话生效的文字改得与角色无关：`task_output` 说明不再提 `send_message`；重启后子智能体丢失的通知不再让模型「新开一个子智能体」。

## 未验证与遗留

- 已在应用里核对真实请求：协调 Agent 的 31 次请求都没有子智能体工具，成员和普通会话仍有。
- `agent_codex`、`agent_claude_code` 只在 Agent form 层测过，端到端用例没有开这两个插件。
- `task_list`、`task_stop` 的说明仍提到子智能体（描述已有任务，不要求去开）。

## 关键文件

- `packages/core/runtime/src/harness/agent-factory-plugin.ts`
- `packages/space/tool-space/src/texts.ts`
- `packages/background-tasks/background-tasks/src/texts.ts`
- `packages/background-tasks/tool-background-tasks/src/tools.ts`
