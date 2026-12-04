## 2026-12-04 23:47 | Task: 修复外部事件卡的订阅对应

### Execution Context

- Agent ID: fix-c2
- Base Model: GPT-6 (Codex)
- Runtime: Codex CLI

### 用户诉求

同一 Space 有多条同来源订阅时，卡片误报已删除。按主订阅 id 对应，删除只影响对应卡；兼容无 id 的旧流水。保留外部卡包装头预览问题，不提交、不操作既有 Electron。

### 改动与动机

- 消息索引原本丢弃投递请求的 subscriptionId，前端按来源唯一性查找，又把歧义当作删除。
- 外部事件和回复索引保留可选 subscriptionId；卡片优先按 id 对应，与订阅设计 §11.1 的主订阅规则一致。
- 旧流水没有 subscriptionId 时一律显示「无法确定的订阅」，无链接。当前来源唯一也不能证明历史归属，不回退、不自动回填或猜选主订阅。
- 增加落盘重开、旧索引读取、同来源分别定位、删除隔离及关闭仍保留链接的回归测试；同步订阅设计。

### 验证

先红后绿：新增后端主订阅测试修复前失败；新增两条卡片回归修复前失败。最终 Space 49、shared 384、subscription 41 个测试通过；Desktop 全量 3664 通过、5 跳过；卡片定向 34 通过。shared、Space、Desktop 类型检查通过，6 个改动 TS/TSX 文件 Biome lint 通过，高频读写及规模测试覆盖检查通过。

### 未验证与遗留

- Electron 真实交互、主题和窄窗未覆盖；遵守不操作既有实例的限制，复验步骤交主会话。
- 旧流水无订阅 id 时无法证明精确归属，一律显示未知；新增消息需主会话协调构建并加载后端更新。
- 外部卡正文预览包装头问题按要求不改。

### 关键文件

- packages/util/shared/src/space/message.ts
- packages/space/space/src/messages.ts
- packages/space/space/src/test/message-subscription.test.ts
- apps/desktop/src/renderer/components/space/model/space-selectors.ts
- apps/desktop/src/renderer/components/space/blocks/ExternalCard.tsx
- apps/desktop/src/renderer/test/space-blocks.test.tsx
- docs/design-docs/多智能体协作/agent-space-V1-06-订阅.md

### 2026-12-05 00:38 复验补修：旧卡不能按当前唯一来源猜归属

- 主会话复验发现：同来源 A、B 中删除 A 后，旧 A 卡没有 subscriptionId，却被唯一来源回退显示成 B。根因在 `space-selectors.ts:230`：当前订阅数量不构成历史归属证据；首轮测试只覆盖多条与空列表，漏了删除后只剩另一条的状态变化。
- 按主会话确定的规则，selector 对所有无 id 记录返回 null，由现有卡片显示「无法确定的订阅」且无链接；有 id 精确查找照旧。保留调用签名，未修改 ExternalCard 或其他调用文件。
- 修改卡片测试：旧 A 卡从 A+B → 只剩 B → 只剩 A → 空列表全程未知、无按钮；显式检查旧 A 正文保持。正常消息测试 fixture 带明确 id，继续验证 id 匹配和权限文案，避免依赖已废弃的来源回退。
- 先红后绿实跑：`pnpm --filter @actspace/desktop test src/renderer/test/space-blocks.test.tsx` 修复前 1 失败、33 通过，失败准确落在删除 A、剩 B 后的未知文案断言。日志：`tmp/acceptance/c2-r2-red.log`。
- 修复后 `pnpm --filter @actspace/desktop test src/renderer/test/space-blocks.test.tsx src/renderer/test/space-model-selectors.test.ts src/renderer/test/space-session-timeline.test.ts`：3 文件、74 测试通过。日志：`tmp/acceptance/c2-r2-green.log`。
- `pnpm --filter @actspace/desktop typecheck`：renderer 与 Electron 两段通过。日志：`tmp/acceptance/c2-r2-typecheck.log`。
- `pnpm exec biome lint apps/desktop/src/renderer/components/space/model/space-selectors.ts apps/desktop/src/renderer/test/space-blocks.test.tsx`：2 文件通过。日志：`tmp/acceptance/c2-r2-lint.log`。
- 本次只修改 selector、卡片测试、订阅设计和本 history 四个文件；未构建或清理产物、未提交、未操作 Electron。真实界面复验待主会话：重新进入原 Space，确认旧 A 卡保持未知且无链接，新 A 卡已删除，B 的有 id 历史卡仍正确可点。首轮临时报告中“唯一来源回退”的描述由本节及更新后的订阅设计取代。
