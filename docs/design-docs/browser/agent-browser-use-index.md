# Browser Use 设计专题入口

> 插件状态：默认不加载，在 扩展 › 插件 中开启后重启生效。

Browser Use 通过 Chrome Extension 接入用户浏览器。Go 命令库定义命令 ID、参数、风险和实现状态。[集成设计](agent-browser-use-integration-design.md)统一维护通信协议、安装升级和权限分层。

## 当前职责

| 层 | 负责 |
| --- | --- |
| `packages/browser/tool-browser` | 工具定义与注册、action 风险判断、结果脱敏与裁剪、Turn transport |
| 本机 Host | 准备组件，发现并验证实例，绑定通信端点，向 Runtime 提供 Browser capability |
| Go command engine | 62 条 canonical command、参数校验、Session/tab ownership、CUA/DOM CUA/Locator、等待与批处理 |
| Injected Locator runtime | 页面内定位、accessible name、open Shadow DOM、actionability、文本与表单语义 |
| Chrome Extension | Native Messaging、`chrome.debugger`、Tabs/History/TabGroups/Downloads、事件转发与光标 |

当前只有 Chrome Extension 路线。CLI 保留安装、诊断、人工调用和机器可读帮助；Agent 正常调用不经过 Bash CLI。

## 模型工具面与权限

宿主端口就绪后，插件注册 9 个分类工具和 `browser_help`、`browser_run`。工具声明只在 Agent 模式可见，还受工具开关和调用范围限制。`browser_help` 用于查询 schema，无需先调用它来解锁其他工具。

分类工具为 `browser_cua`、`browser_dom`、`browser_locator`、`browser_navigation`、`browser_tabs`、`browser_user`、`browser_wait`、`browser_io`、`browser_debug`。62 条叶子能力通过 category/action 调用，不平铺为 62 个模型工具。

- [集成设计](agent-browser-use-integration-design.md)的「权限分层」说明动作禁用、审批和批处理。连接 Chrome 只授权本机组件准备与目标绑定。
- Browser 文本经过脱敏和裁剪后进入普通 `tool/result` 持久化；截图存为 Session artifact。不能承诺读取结果仅临时存在。

## 生命周期

每个 Chrome 扩展实例启动自己的 Native Host。Browser transport 按 `sessionId + turnId` 懒创建并复用，Turn 结束时关闭。执行中断线不会自动重放写操作。下次建立连接时重新验证目标。

页面 Locator 源码为 TypeScript，构建为 JavaScript 后由 Go `go:embed` 打入二进制，经 CDP 注入页面。产品运行时不需要 Node 或 Playwright。模型使用 `browser_locator`；canonical ID 的 `playwright_*` 前缀仅为兼容命名。

## Bridge：Host、协议与安装

Bridge 主线实现位于仓库顶层 `browser-bridge/`，属于 Host capability。当前产品路径只有 Chrome Extension → Native Messaging Host → Browser Tools；不提供独立 CDP backend 或 IAB fallback。

### 调用链与职责边界

```text
Agent → packages/browser/tool-browser → 本机 IPC（Unix 域套接字或 Windows 命名管道）
      → Go command engine → Extension primitive RPC
      → chrome.debugger / Chrome APIs → 用户真实 Chrome
```

本机 Host 的浏览器插件负责组件准备、安装注册、实例验证、目标绑定和状态。Desktop 主进程处理需要 Electron 的操作，包括选择扩展源码目录、打开浏览器扩展页和在文件管理器里显示目录。

[集成设计](agent-browser-use-integration-design.md)的「通信协议」说明端点发现、版本、帧格式和实例路由，「安装升级与状态探测」说明固定扩展身份、替换二进制与重试。CLI 的 `help`、`doctor` 和 `capabilities` 用于人工诊断。

## 阅读与维护

1. [集成设计](agent-browser-use-integration-design.md)：通信协议、安装、权限和输出边界。
2. [命令面](agent-browser-use-command-surface.md)：62 条命令参数与行为。
3. [命令实现](agent-browser-use-command-implementation.md)：实现分层、CDP 原语与源码导航。
4. [技术债表](../../exec-plans/tech-debt-tracker.md)的「Browser Use 遗留」列出安装、打包和真实 Chrome 验收的缺口。

源码入口：`packages/browser/tool-browser/src/plugin.ts`、`node-capability.ts`，`packages/core/agent/src/agent-mode-policy.ts`，`browser-bridge/apps/cli/internal/commands/registry.go`。命令变化先更新 Go registry，再运行 `node scripts/check-browser-command-registry.mjs`。该检查验证生成 metadata 和文档标题 parity，不替代真实 Chrome 验收。
