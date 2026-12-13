## [2026-12-13 11:25] | 更新远程工具的共享模块清单

### 执行环境

Codex（GPT-6），fix-e，Node.js 22 和 pnpm。

### 用户诉求

确认共享模块来源变更对插件装载的影响，修复包一致性检查。

### 改动与原因

connections 开始值导入 `availableTools`。生成器按包名排序选取引入方，重新生成后只有 `@actspace/tool-remote-hand` 的 `from` 改为 `@actspace/connections`。

Host 优先从 Runtime 解析其直接依赖，失败才使用引入方的目录。此处解析文件不变。connections 仍在 Host 提供可选端口，Harness 缺少该端口时仍能加载插件，远程工具保持不可用。

### 验证与遗留

修前生成校验失败。修后包一致性检查、全仓类型检查、connections 和 tool-remote-hand 包测试通过。运行时对照确认全部 138 项的说明符、URL 和哈希相同。仅做自动化验证，未重新打包或部署。无遗留。

### 关键文件

- `packages/core/runtime/src/harness/shared-modules.generated.ts`
