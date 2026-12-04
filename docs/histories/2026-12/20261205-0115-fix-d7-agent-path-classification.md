## 2026-12-05 01:15 | Task: 修正 per-Agent 路径的纯文本展示分类

### Execution Context

- Agent ID: fix-c2（D7 修复执行者）
- Base Model: GPT-6 (Codex)
- Runtime: Codex CLI

### 用户诉求

D7 纯文本包审批卡错误显示代码无隔离警告；检查设置包行、自进化改动种类和提交摘要是否遗漏 Agent 路径，并按主会话追加授权修复历史分类。不提交、不操作既有 Electron。

### 改动与动机

- 审批卡分类排除了根 harness.yml，却未排除 agents/<id>/harness.yml；审阅文件列表保留真实路径，所以启用纯文本包被当作代码。现在排除根及 Agent 配置、Agent context 目录，包 context 与元数据规则保留。其他路径仍视为代码。
- 历史分类的预筛选和 changeKinds 只认 bundles 路径，遗漏 agents/<id>/context。两层都识别该上下文路径；直接按路径判断，不依赖提交的 Agent 标记，覆盖旧提交和删除文本。配置本身仍不计种类。
- 设置包行使用结构化 textEntries/skills，没有同类路径判断；待审核种类和提交摘要经 agentViewPaths 转换路径后计算，无相同遗漏。历史列表从原始路径算 kinds，已在本次修复。
- 同步前端审批规范及 harness-repo README。未修改并行中的 plugin-manager、context-texts 或 V3-03 文档。

### 验证

- 先红：审批测试 2 失败、38 通过；新增历史测试 3 失败。
- 后绿：Desktop 相关 5 文件、143 测试通过；harness-repo 全量 18 文件、163 测试通过。
- Desktop（renderer/Electron）与 harness-repo 类型检查通过；5 个改动 TS/TSX 文件 Biome lint 通过。
- harness-repo 构建持 acceptance/build.lock（owner=fix-c2），结束即释放，通过。
- 日志及详细命令：tmp/acceptance/fixes/d7.md。

### 未验证与遗留

- Electron 真实交互、窄区和主题复验未覆盖，交主会话协调；未启动、重启或终止任何既有进程。
- 未改审批文件去重/展示结构，未改警告措辞，未改执行隔离或审批权限。

### 关键文件

- apps/desktop/src/renderer/components/messages/plugin-edit-model.ts
- apps/desktop/src/renderer/test/plugin-edit-approval.test.tsx
- packages/harness-evolution/harness-repo/src/context-review.ts
- packages/harness-evolution/harness-repo/src/merge.ts
- packages/harness-evolution/harness-repo/src/test/agent-history-kinds.test.ts
- docs/design-docs/frontend/front-中间消息区规范.md
- packages/harness-evolution/harness-repo/README.md
