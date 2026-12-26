## [2026-12-26 18:18] | Task: Space 消息流收起线、收尾话和后台任务工具行

### 🤖 Execution Context

- **Agent ID**: `主会话`
- **Base Model**: `claude-opus-5-6`
- **Runtime**: `Claude Code`

### 📥 User Query

> 收发消息超过两个就收起来；`task_output` 那一行没有中文；汇报下面多出一句「我已把样式测试的结果汇报给用户」。
> 追加：先把汇报工具关掉，不给协调 Agent 用，代码不删，后续再看要不要开。

### 🛠 Changes Overview

**Scope:** `apps/desktop`、`apps/web`、`packages/client/client`、`packages/util/shared`、`packages/space/tool-space`

**Key Actions:**

- **收起线**: 已经汇报完的一段，来往超过 2 条就收成一行；还没汇报的最后一段仍是超过 3 条才收，留最新 3 条。
- **收尾话**: 最后一次 `report_to_user` 之后只剩文字和思考时，均衡档和手机端不画；后面又动了工具照旧，详细档照画。
- **后台任务工具行**: `task_list`、`task_output`、`task_stop` 显示「查看后台任务」「查看后台输出」「停止后台任务」，不再拼英文结果；失败原因收在展开项里。
- **关掉 `report_to_user`**: `REPORT_TO_USER_ENABLED` 为 false 时不注册、不进清单，提示词改为「每一轮的最后一段回复就是汇报」。实现、界面对旧会话的显示和对应测试都保留。

### 🧠 Design Intent (Why)

原来的线是超过 3 条，常见的「收两条、发一条」收不起来。汇报工具调用完模型还要说一句话才结束，这句是说给自己听的，复述判断只认得出和汇报原文相同的文字。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只跑了自动化测试，没有在 Electron 和手机上看过真实会话，也没有用真实模型验证协调 Agent 会不会把该说的都写进最后一段回复。
- **遗留**：`report_to_user` 以后要不要再开，等用一段时间再定。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/space-timeline.ts`
- `apps/web/src/sessions/turn-model.ts`
- `packages/client/client/src/sessions/tool-card.ts`
- `packages/util/shared/src/tool-words.ts`
- `packages/space/tool-space/src/gate.ts`
- `packages/space/tool-space/src/texts.ts`
