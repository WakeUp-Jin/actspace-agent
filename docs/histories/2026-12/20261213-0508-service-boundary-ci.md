## [2026-12-13 05:08] | Task: 服务边界全量检查修复

### 🤖 Execution Context

- **Agent ID**　V3 A
- **Base Model**　GPT-6
- **Runtime**　Codex，macOS，Node 22，pnpm 10

### 📥 User Query

> 修复设置测试、CLI 旧环境文件夹具和严格包检查的三处稳定失败，保留凭据检查强度和旧目录拦截。

### 🛠 Changes Overview

- `e4ecd9a5` 首轮 25/29。`pnpm test`、密钥扫描、仓库检查和 CI 失败。补跑严格包检查也失败。`1f7177b3` 修复三处稳定问题。
- 设置测试用独立哨兵值检查设置文件和公开快照，覆盖轮换前后、准备失败和订阅凭据。
- CLI 测试运行时组装旧环境文件的赋值行，保留原有拒绝断言和密钥扫描规则。
- 严格包检查区分工作区顶层插件目录与包内子目录，加入同一文件混合引用和相对导入的回归用例。

### 🧠 Design Intent (Why)

系统临时目录可能包含普通单词。凭据断言应检查实际写入的数据。Host 在包内装配 RPC 插件，规模测试登记应保留真实源码位置。

### Unverified & Leftovers（未验证与遗留）

- `b8eac10c` 第二轮 28/29。原三处通过，macOS 打包成功。仅 `pnpm test` 失败。删除行显示完整路径，测试要求文件名。`73769357` 改回文件名，悬浮仍可读全路径。
- 两轮测试分别有 13 和 10 条用例超时，各有 1 个初始化钩子超时。原时限单跑都通过。负载下偶发超时留作后续。
- `73769357` [第三轮全量检查](../../exec-runs/20261212-service-boundary-v2/execution-process.md)通过 28/29。仅 `pnpm test` 首轮有 2 条用例超时，按原时限逐文件复跑均通过。删除审批文案测试通过，未发现稳定失败。ad-hoc 打包成功，包内提交号一致。未启动应用。

- `73769357` 打包窗口首验失败。主进程无法加载仅列为开发依赖的 `@actspace/tool-runtime`。见 [`7d0fe761` 修复记录](20261213-0645-desktop-package-runtime.md)。
- `7d0fe761` 第四轮 29/30。仅 `pnpm test` 一条超时，单文件复跑 48/48。未发现稳定失败。ad-hoc 打包成功，静态解析无缺失。打包窗口复验 6/6。借手历史详情首行只有 `$`，成员页两处显示同一封协调者来信正文。

### 📁 Files Modified

- `packages/settings/settings/src/test/lifecycle.test.ts`
- `apps/cli/src/test/seed-commands.test.ts`
- `scripts/check-package-cutover.mjs`
- `scripts/test/package-cutover.test.mjs`
- `apps/desktop/src/renderer/components/messages/DeleteFileBlock.tsx`、`apps/desktop/src/renderer/test/approval-path-tail.test.tsx`
