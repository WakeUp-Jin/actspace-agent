## [2026-12-13 05:08] | Task: 服务边界全量检查修复

### 🤖 Execution Context

- **Agent ID**　V3 A
- **Base Model**　GPT-6
- **Runtime**　Codex，macOS，Node 22，pnpm 10

### 📥 User Query

> 修复设置测试、CLI 旧环境文件夹具和严格包检查的三处稳定失败，保留凭据检查强度和旧目录拦截。

### 🛠 Changes Overview

- 设置测试用独立哨兵值检查设置文件和公开快照，覆盖轮换前后、准备失败和订阅凭据。
- CLI 测试运行时组装旧环境文件的赋值行，保留原有拒绝断言和密钥扫描规则。
- 严格包检查区分工作区顶层插件目录与包内子目录，加入同一文件混合引用和相对导入的回归用例。

### 🧠 Design Intent (Why)

系统临时目录可能包含普通单词。凭据断言应检查实际写入的数据。Host 在包内装配 RPC 插件，规模测试登记应保留真实源码位置。

### Unverified & Leftovers（未验证与遗留）

范围为基础 CI、严格包检查及受影响包的测试，未重跑全仓测试或窗口验收。

### 📁 Files Modified

- `packages/settings/settings/src/test/lifecycle.test.ts`
- `apps/cli/src/test/seed-commands.test.ts`
- `scripts/check-package-cutover.mjs`
- `scripts/test/package-cutover.test.mjs`
