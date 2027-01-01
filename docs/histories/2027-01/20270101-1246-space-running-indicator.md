## [2027-01-01 12:46] Space 运行中的扫光跟随当前动作

### 执行环境

Codex（GPT-6），桌面端 renderer。Computer Use 由 gpt-6.1-sol 尝试验收。

### 用户诉求

> 运行时用户能看到的当前动作应该持续扫光，搜索和读取时也要看得出还在工作。

### 改动与原因

- Space 消息流拆分当前轮时记录最后一个前台动作。单行、收起摘要和展开后的当前步骤共用 2 秒循环的文字扫光，切换时按文档时间对齐。并行步骤只突出一个，避免多行争夺注意力。
- 去掉「正在运行」及其秒表。等待模型时显示「思考中…」，可见正文在输出、等待审批、停止时不追加状态行。保留原来的运行人数和折叠操作。
- 添加停在搜索、读取、命令阶段的可选 mock，更新消息流规范和回归测试。普通会话和 Web 保留原来的呈现。

### 验证与未覆盖

- 消息流与时间线测试 51 项通过。范围回归 807 项中 806 项通过。归档统计测试使用 2026 年日期并固定期望省略年份，跨年后页面显示年份，断言失败。统计代码和测试未改。
- 浏览器自动化在「发布验收」检查了搜索、读取、命令、展开再收起、等待和减少动态效果。切换时遮罩和文字的动画时间一致。隔离 Electron 自动化验证了主窗口启动。
- Computer Use 的浏览器连接不可用，原生应用接口超时，未完成该方式的交互验收。隔离环境未接模型，未验证真实模型产生的工具流。

### 关键文件

- `apps/desktop/src/renderer/components/space/session/{space-timeline.ts,SpaceSessionView.tsx,SpaceStream.tsx,RunningTail.tsx}`
- `apps/desktop/src/renderer/components/messages/{ToolLogShimmer,ToolLogLine,BashRunBlock,ToolActivityGroup}.tsx`
- `apps/desktop/src/renderer/styles/base.css`
- `apps/desktop/src/renderer/mock/scenarios/space.ts`
- `apps/desktop/src/renderer/test/space-session-flow.test.tsx`
