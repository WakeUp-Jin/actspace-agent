## [2026-12-13 12:08] | 交付写入后刷新打开的 Space 库

### 执行环境

Codex（GPT-6），fix-f，Node.js 22，pnpm 和 Vitest。

### 用户诉求

直接向成员发消息让它交付文件时，常开的库要及时显示新文件或同路径的最新交付时间。

### 改动与原因

用户发起的成员轮次不会向协调者发结果消息。此前库面板依赖结果消息重读，直聊交付会一直显示旧数据。

- 新增不带文件数据的 `library-changed`。本机交付、命令交付、远程收件和恢复补记在同一处判断最新记录是否变化。每批最多推一次，重放旧日志和重复交付不推。
- Host 客户端放行该事件。桌面库面板进入时和收到事件时重读，只采用最后一次请求的结果。结果消息保留原本的消息行为。
- 增加直聊轮中批量交付、同路径再次交付、写失败、重试、转发和面板回归测试。同步 Space 设计和包说明。

### 验证与遗留

以服务、客户端和桌面自动化测试验证。未用打包应用、真实模型和远程服务器复验。此次只处理交付记录写入，成员改名和移出引起的交付者信息变化由编排者另行跟进。

### 关键文件

- `packages/util/shared/src/space/space.ts`
- `packages/space/space/src/{deliveries,service}.ts`
- `packages/client/client/src/host/notification.ts`
- `apps/desktop/src/renderer/components/space/{model/space-store.ts,panel/LibraryPanel.tsx,use-space-live-effects.ts}`
- `docs/design-docs/多智能体协作/front-space-库.md`
