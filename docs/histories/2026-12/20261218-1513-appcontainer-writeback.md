## 2026-12-18 | 报告 AppContainer 副本写回结果

### 用户诉求

PR #158 中，删除或改名会阻断同次命令的所有写回。命令失败时模型也无法知道工作区是否改变。

### 改动与原因

- 工作区和临时目录共用本次快照的副本身份索引。跳过删除和改名，保留原路径，改名目标不写回。按身份识别避免误判同内容的独立新增。其他改动仍先检查两棵目录树再写入。
- 保留原有成功提交条件。沙箱通过 `facts.writeback` 说明副本改动已丢弃或返回跳过项。提交本身报错时沿用清理错误，不能推断文件都已回滚。
- PowerShell 工具说明、前台结果与后台终态摘要说明写回边界，改名显示「原路径 → 新路径」。同步设计、包说明和插件文档生成器。

### 验证与遗留

通过临时目录和模拟进程覆盖混合写入、跨目录改名、路径校验、冲突、非零退出、超时、取消与结果截断。未在 Windows 上运行原生 AppContainer。仅根据最终快照判断改名，复制后删除会按独立新增和删除处理。

### 关键文件

- `packages/sandbox/sandbox-appcontainer/src/workspace.ts`
- `packages/sandbox/sandbox/src/types.ts`、`src/execution.ts`
- `packages/shell/tool-pwsh/src/plugin.ts`、`src/output.ts`
- `scripts/generate-actspace-docs.mjs`
