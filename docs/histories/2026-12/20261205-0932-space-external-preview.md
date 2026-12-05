## [2026-12-05 09:32] | Task: 修复 Space 外部事件原文预览

### Execution Context

- Agent ID：ui-2
- Base Model：GPT-6（Codex）
- Runtime：Codex CLI

### User Query

> 按已确认 demo 的 A 建议，外部卡显示包装前原文、最多两行，空事件显示「（空内容）」；兼容旧索引并检查右栏动态。只修这一项，不提交、不 build、不重启开发环境。

### Changes Overview

- Space 索引从 `request.event.text` 截取 80 个 Unicode 字符；模型信箱仍收取订阅模块提供的完整包装文本。
- 旧索引只有 80 字，未保存正文预览。按主会话审阅意见，删除正文恢复及实体解码逻辑；读取时将无来源标记且以 `<external_event source="` 开头的 external 行显示为「（早期记录，没有保存内容预览）」，不重写日志。新索引保留内部来源标记，防止原文本身像包装时在重启后误处理。
- 外部卡使用现有 `line-clamp-2` 与语义颜色；空白正文显示淡色「（空内容）」。右栏动态使用同一原文索引，空事件同步显示占位。外部卡与动态的早期记录提示都和空内容一样使用淡色。
- 同步界面规范对应两行与 Space 包 README。

### Design Intent

预览属于给人看的事件信息，不应被给模型的包装头占满。来源、订阅链接、外部内容提醒和回复状态保留。

### Verification

- 红测试：Space 新增预览用例 9 失败，外部卡与动态各 1 失败，随后修复转绿。
- 审阅修订先跑红测试：旧头替换 1 项、卡片与动态淡色各 1 项失败；修复后 Space 包 57 项、桌面相关 62 项通过。订阅包此前 41 项通过，本次未改订阅模块。
- Space typecheck、根目录 lint、frontend tokens/theme、current docs、hot-path reads、scale tests 检查通过。
- 桌面 typecheck 被并行配对测试 `host-pairing-progress.test.tsx` 的 requestId 可选/必填类型不兼容阻塞；未修改该文件。
- 单独 Electron typecheck 同样被并行配对契约及 `fixed-renderer-ipc.ts` 的 `RuntimeJsonValue.command` 类型错误阻塞；本项文件无报错。

### Unverified & Leftovers

- 未执行浏览器或 Electron 的真实交互验收；由主会话统一复验浅色、深色、窄窗，包含新事件、空事件、重启重读及动态面板。
- 已被旧 80 字截断完全丢失的正文无法从索引恢复，改为早期记录说明；本次不读额外历史、不修改验收数据。
- 未提交、未 build、未启动或重启应用。

### Files Modified

- `packages/space/space/src/messages.ts`
- `packages/space/space/src/test/external-preview.test.ts`
- `packages/space/space/src/test/message-subscription.test.ts`
- `packages/space/space/README.md`
- `apps/desktop/src/renderer/components/space/blocks/ExternalCard.tsx`
- `apps/desktop/src/renderer/components/space/panel/feed-model.ts`
- `apps/desktop/src/renderer/components/space/panel/FeedRow.tsx`
- `apps/desktop/src/renderer/test/space-blocks.test.tsx`
- `apps/desktop/src/renderer/test/space-panel-activity.test.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`（只改外部事件卡与动态外部事件两行）
