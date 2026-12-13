## [2026-12-13 11:25] | 清除 PeerCalls 测试的未使用变量

### 执行环境

Codex（GPT-6），fix-e，Node.js 22，pnpm 和 Biome。

### 用户诉求

消除审批同步用例的 lint 报错，保持测试含义。

### 改动与原因

串行顺序用例通过 `binding` 和 `request` 使用配对关系。删除该用例没有读取的 `pairingId` 解构项，保留配对创建、请求和断言。

### 验证与遗留

修改前单文件 lint 复现未使用变量。修改后全仓 lint、类型检查及审批同步用例通过。仅做自动化验证，无遗留。

### 关键文件

- `scripts/test/peer-calls.test.mjs`
