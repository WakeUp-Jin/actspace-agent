## [2026-12-13 13:26] | 更新官网 SVG 工具链的 css-what

### 执行环境

Codex（GPT-6），fix-osv，Node.js 22.23.4，pnpm 10.33.0。

### 用户诉求

解决 PR #153 中 OSV 对 css-what 7.0.0 的三条告警，保留现有扫描规则并验证 SVG 优化兼容性。

### 改动与原因

官网 Astro 引入 SVGO 4.1.0。SVGO 自身及其依赖 css-select 6.0.0 都要求 css-what 7.x。当前最新版 SVGO 仍有这一限制，因此在根 pnpm.overrides 固定 css-what 8.1.0，同步更新两处锁文件引用。其他包版本保持不变。

### 验证与遗留

通过 Astro 的 ESM 入口实际优化带组合、类名和属性选择器的 SVG，升级前后输出一致。冻结安装、官网测试与构建、根构建、类型检查、包边界、lint 和基础 CI 均通过。本机未安装 osv-scanner，OSV 结果需由 CI 确认。

### 关键文件

- `package.json`
- `pnpm-lock.yaml`
