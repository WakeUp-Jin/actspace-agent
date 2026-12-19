## [2026-12-19 11:16] | Task: 稳定提示词缓存前缀并加入真实 Host 回归测试

### 🤖 Execution Context

- **Agent ID** `Codex / E`，汇总同一工作区 A–D 的改动
- **Base Model** GPT-6
- **Runtime** Codex 本地工作区，macOS arm64，Node.js 22

### 📥 User Query

> 同一会话只有六类变更能改变系统提示词或工具清单。使用真实插件验证多步、跨轮和重启，确认测试能抓住旧行为，完成全仓验证和计划收尾。

### 🛠 Changes Overview

- A 将选中的 Skill 正文随本轮用户消息保存并按轮统计。目录保留在系统提示词里，工作区和数据扩展状态移入运行时补充。
- B 统一缺省归属和 `agt_main`，固定历史工具说明和 Space 角色工具，动态成员信息走补充。会话长成 Agent 后，下一轮才切换 Harness、历史说明和工具。
- C 按会话分配脚本目录，跨重启复用。fork 共享父目录，普通委派独立。收窄写入授权，清理已删除会话和闲置目录。
- D 按请求传递缓存时长，连接显式设置优先。DeepSeek 深度搜索和文档解析按开关和模式展示，执行时检查连接。
- E 用桌面 Host 默认插件和本地模拟模型逐次比对出站系统消息、有序工具定义、Journal 生效 digest 和请求快照。三种角色分别经历同轮多步、断连、重连、选择与取消 Skill、Space 更新及归档恢复、重启。检查六类允许变化的触发条件，分别切换 DeepSeek 两个设置，另验启用浏览器插件。复用插件编辑夹具，验证私有上下文文件在空闲后生效，以及长成后断流重试仍沿用当前轮的前缀。Runtime 测试补充配置拒绝与禁用后的恢复检查。
- 全仓测试额外发现 macOS 临时工作区路径别名会让文件搜索返回绝对路径。grep 和 glob 改用与搜索目标一致的真实根目录展示相对路径，grep 据此判断文件大小限制，保留原有准入校验。

### 🧠 Design Intent (Why)

供应商按前缀匹配缓存。把动态事实移到对话尾部，避免一次无关变化使后续内容失去缓存命中。系统提示词和工具定义独立去重，验证时允许沿用上轮的记录，也检查不该出现的重复写入。

### 验证

- 隔离副本仅使用 `fed17078e` 修复前的 Host 工具端口，其余运行依赖沿用当前构建。普通会话断开 DeepSeek 后的首个请求，工具序列中原来是 `deep_search` 的位置变为 `delete_file`，测试如期失败。另用 `git archive` 导出 `fed17078e` 的完整运行代码，按锁文件离线独立安装依赖，构建后放入相同测试和夹具。4 项全部在第 2 次出站请求（Journal 序号 27）因历史列表的 `updatedAt` 改变而失败。当前版本 4 项全部通过。
- 依赖和 Electron 构建、前缀进程测试 4 项、Runtime validator 测试与类型检查、lint、高频读写及规模覆盖检查通过。
- 搜索包增加目录别名回归测试。修复前两项失败，修复后 11 项通过，1 项仅限 Windows 跳过。该包类型检查和路径边界检查通过。
- `pnpm test:scripts` 自动发现 4 项前缀测试。共 445 项通过、3 项跳过（两项 Windows、一项需专用磁盘耗尽环境）。
- 首轮 `pnpm test` 仅文件搜索包失败。修复后重新构建依赖和 Electron，完整复跑通过（脚本并发 4，工作区并发和 Vitest worker 上限各 2）。脚本结果与单独执行一致。104 个包命令成功，包内合计 9,485 项通过、61 项跳过，含两个允许无测试文件的包。
- `./scripts/ci.sh` 基础检查和 `git diff --check` 通过。核对六类触发的设计规范，完成后移除计划和索引入口，运行 `pnpm check:docs` 复核。

### Unverified & Leftovers（未验证与遗留）

- 仅验证本地 Host 和模拟模型的请求。未测真实供应商的缓存命中、计费与 DeepSeek 服务可用性，未做 Electron 界面、真实浏览器操作、安装包及其他平台实机验收。
- 本次任务无遗留失败项。规模测试覆盖检查报告既有 12 个入口中仍有 6 个待补。

### 📁 Files Modified

- `packages/context/`、`packages/stats/stats-read-model/`、`packages/core/runtime/src/`
- `packages/session/session-transcript/`、`packages/space/tool-space/`、`packages/server-agent/tool-space-remote/`、`packages/util/shared/src/space/agent.ts`
- `packages/shell/`、`packages/sandbox/`、`packages/core/agent-loop/`、`packages/llm/llm-pi-ai/`
- `packages/host/agent-host/`、`packages/web/tool-deep-search/`、`packages/document/tool-document/`
- `packages/fs/tool-fs-search/src/node-ports.ts`、`packages/fs/tool-fs-search/src/test/node-ports.test.ts`
- `scripts/test/host-prompt-cache-prefix-process.test.mjs`、`scripts/test/fixtures/plugin-edit-host.mjs`、`scripts/test/plugin-edit-process.test.mjs`、`scripts/test/host-subagent-fork-cache-process.test.mjs`
- `docs/design-docs/上下文管理引擎设计/agent-context-engine.md` 及相关设计规范与包说明
