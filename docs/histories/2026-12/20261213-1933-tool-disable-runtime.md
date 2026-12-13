## [2026-12-13 19:33] | Task: 让工具开关在下一次模型请求生效

### 🤖 Execution Context

- **Agent ID**: Codex 主会话
- **Base Model**: GPT-6
- **Runtime**: Codex / Node.js 22 / pnpm

### 📥 User Query

> 后端按设置隐藏并拒绝已关闭的工具，补齐浏览器分组和能力开关，图片生成按当前配置提供服务。无需重启。

### 🛠 Changes Overview

- Host 通过可选端口 `actspace.host.tool-policy` 查询当前内存设置。只保留最近一份禁用名称集合，兼容设置中的 `edit_file_diff` 和注册名 `edit_file`。
- ToolRegistry 在列举和按名获取工具时统一检查，覆盖 `browser` 组。浏览器权限检查同时覆盖单条和批量命令，拒绝禁用的下载、文件上传和剪贴板写入。
- 主 Agent 按实际注册情况绑定工具。图片生成未配置时从模型列表隐藏，调用时读取当时的服务地址、模型和 Key。
- 同步工具插件边界、图片生成和 DeepSeek 工具文档及自动生成的插件参考。

### 🧠 Design Intent (Why)

插件完整性取决于注册情况。把暂时不可见的工具当成缺失，会导致同一插件关闭部分工具时无法启动 Run，也会让重新开启的工具在本轮缺少 Scope 绑定。分开检查后，每次请求都能使用最新的设置，查询成本与会话长度无关。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：六个相关包构建、类型检查和测试通过。模拟模型连续请求验证关闭、恢复与再次关闭，临时设置库和模拟 HTTP 验证图片服务配置更新。热路径、规模测试覆盖、文档和包边界检查通过。
- **未验证**：未运行 Electron 界面、真实模型、真实 Chrome 桥或付费图片服务。
- **遗留**：无。

### 📁 Files Modified

- `packages/core/tool-runtime/src/{host-ports,manifest,registry,runtime}.ts`
- `packages/core/agent/src/agent-form.ts`
- `packages/core/runtime/src/harness/{agent-factory-plugin,default-harness,default-harness-definition}.ts`
- `packages/host/agent-host/src/node-ports/tool-host-services.ts`
- `packages/browser/tool-browser/src/plugin.ts`
- `packages/image/tool-image-generation/src/plugin.ts`
- 各包对应测试及 `docs/design-docs/agent-plugin-runtime/agent-tool-plugin-boundaries.md` 等后端设计文档
