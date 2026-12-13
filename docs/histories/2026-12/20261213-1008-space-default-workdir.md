## [2026-12-13 10:08] | 让默认工作区里的 Space 交付入库

### 执行环境

Codex（GPT-6），fix-b，Node.js 22，pnpm 和 Vitest。

### 用户诉求

默认工作区和手选目录走相同解析。成员交付的相对路径和绝对路径都要入库。

### 改动与原因

- 创建和重置工作目录时先确定实际绝对路径，写入 Space，传给协调者与共享目录的本机成员。取不到目录时提示选择。内部会话端口要求传入路径。
- 会话头有了工作目录，原有增量投影可以按交付时的目录解析相对路径。独立工作树保留自己的路径。命令交付和向远端发文件也使用同一套目录解析。
- 测试覆盖默认、手选、重置、重开、成员目录和模拟远程发文件。

### 验证与遗留

Space 全包测试通过。未启动桌面端或连接真实服务器，未迁移既有数据或回填过去遗漏的交付。

### 关键文件

- `packages/space/space/src/service.ts`
- `packages/space/space/src/ports.ts`
- `packages/space/space/src/plugin.ts`
- `packages/space/space/src/test/{helpers,deliveries.test,list-state.test,member-files.test}.ts`
- `packages/space/space/README.md`
- `docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md`
