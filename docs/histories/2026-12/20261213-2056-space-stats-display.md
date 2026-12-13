## 2026-12-13 20:56 | Space 统计的未知花费和工具排名

### Execution Context

Codex，GPT-6，本地工作区。

### 用户诉求

Space 统计里未知花费显示半角 `-`，底部工具列表隐藏 Codex 和 Claude Code 内部工具。其余保持原样。

### 改动和原因

- 总花费、Agent 和模型行共用 Space 原有的未知花费判断，只换占位字符。
- 工具排名按本地插件来源和跨服内置引擎成员标识过滤，保留其他来源的同名工具。工具合计仍包括全部调用、失败和审批等待时间。

### 验证与边界

统计库和桌面统计测试覆盖缺价、已知金额、同名工具、子会话和跨服回执。未连接实际引擎或跨服服务，未做 Electron 交互验收。旧索引同一汇总行只保留最后一个插件标识，普通跨服成员的回执没有逐工具来源，无法拆分其中混合的调用。

### 关键文件

- `apps/desktop/src/renderer/components/space/panel/stats-model.ts`
- `packages/stats/stats-read-model/src/space-stats-query.ts`
- `docs/design-docs/多智能体协作/front-space-统计.md`
