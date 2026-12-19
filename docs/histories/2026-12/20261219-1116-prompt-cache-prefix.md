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

### 复审修复（第 4、5、9–12 项）

- 服务器成员的固定规则取自会话绑定。调用未带上下文或上下文不匹配时，保留角色规则，跳过动态补充。
- Windows 解释器探测属于环境变化。升级、回退或缺失都保留同一份工具定义和脚本提示，审批预览说明实际版本，缺失时调用返回安装建议。
- 只有启动后的 Runtime 定期清理脚本。打开、排队、执行和关闭中的会话及 fork 共享目录受保护。结合会话日志和脚本活动时间判断七天闲置，只有见过持久日志并确认会话目录已删除才提前清理。
- 历史读取、侧聊、审批和其他底座归属判断复用 `sessionAgentOwner`。名册记录、会话快照和远程地址继续保留实例 ID。
- 关键文件包括 `tool-space-remote/src/context.ts`、`tool-pwsh/src/plugin.ts`、Runtime 的 `startup/shell-scratch.ts`、`session/session-controller.ts` 和 `harness/`、`session-transcript/src/paths.ts`、`side-chat/src/plugin.ts`、`tool-runtime/src/prepared-execution.ts`、`agent-host/src/approval.ts`、Harness 工程师及 CLI 和桌面端的会话归属判断。
- 六项回归均在修复前复现。真实 Host 配合模拟模型的前缀测试 10 项通过，覆盖底座审批不带归属、侧聊重启后的边界提示与免审批读取未打开的父会话历史。未在 Windows 实机或 Electron 界面验收。
- 复跑 Runtime 后，构建期间的 7 项失败定向重试通过。另有 3 项涉及工具可见性，处理见下方第 2 项复核。

### 复审修复（第 1、2、3、6、7、8 项）

- 未触发允许的变更时，工具声明和英语学习提示保持稳定。最后一步保留工具并要求直接总结，三个协议的直连和兼容适配器都传递禁用调用选项。模型仍要求调用时，Loop 写入拒绝结果并按步数上限结束。
- 工具开关变更后下一步更新清单，英语学习目标从下一轮生效。搜索和图片生成在执行时读取最新凭据，缺配置返回各自的明确错误。切换英语学习目标时仍立即停止旧目标朗读。
- 用户要求 fork 沿用父请求中的 Skill 正文，插入的消息各自携带所选 Skill。按用户消息序号记录选择和正文，首步 fork 从父 Journal 补齐复制边界之后才写入的正文，后续步骤沿用已有记录。
- 轮中压缩后保留重挂的输入和正文直至轮尾，fork 的合成轮尾交接给子会话首轮。历史投影和当前估算共用同一次折叠，投影版本升到 8 以重建旧索引。
- 关键文件包括 agent-loop 的 `loop.ts`、llm-pi-ai 的两个协议适配器、agent-host 的 `tool-host-services.ts`、english-learning 的 `service.ts`、agent-service 的任务投影与领取逻辑、context-engine 的 `engine.ts` 与 `supplements.ts`、context-skills 与 prompt 的来源、subagent 的 `fork-boundary.ts` 与 `manager.ts`、shared 的 `context-estimate.ts` 和 stats-read-model 的 `context-history-version.ts`。同步对应设计规范和包说明。
- 六项均先复现失败。验证覆盖协议请求体、同轮开关与学习目标变更、首步与后续 fork、同批插入和清空选择、重复压缩及 SQLite 分批投影。真实 Host 进程使用本地模拟模型，未验证外部服务的缓存命中和计费。

### 第 2 项复核（同轮工具变更）

- 取消 Host 和 ToolRegistry 的整轮开关快照。Agent Loop 每步读取当前工具注册和开关，同一步重试复用清单。自写插件生效和原地启用工具均可在下一步使用。
- 修复前，`evolution.test.ts` 的 `word_count` 调用被拒，`in-place-tools.test.ts` 的下一步缺少 `read_file`。保留这两份测试。修正 `hand-seed.test.ts` 的旧预期，有无密钥都列出 `web_search`。
- `host-prompt-cache-prefix-process.test.mjs` 在模型请求期间禁用、再在另一轮启用 `list_directory`，核对下一步出站清单、digest 和记录写入时机。修复前第二次请求仍带禁用工具，修复后通过。同步上下文引擎、工具与设置规范和包说明。
- 复核后，Runtime 整包 353 项、Agent Loop 106 项、Tool Runtime 117 项、Agent Host 245 项和 Host 前缀进程测试 10 项通过。Agent Host 仅限 Windows 的 1 项跳过。lint、文档、高频读写、规模覆盖与差异空白检查通过。
