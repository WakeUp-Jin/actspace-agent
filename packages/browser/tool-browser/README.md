# @actspace/tool-browser

浏览器工具在会话组合内执行。全局工作区插件创建共享的 `BrowserBridgeService`，提供 `actspace.host.tools.browser` 并调用 `registerBrowserMethods` 登记状态、连接、扩展目录、实例切换和安装方法。目录选择和打开操作留在客户端。业务组合启动完成时标记运行时已就绪，切换实例和重连保留此状态。断开连接时结束本轮使用并释放套接字，组合卸载时清除就绪状态。

桌面服务提供浏览器能力。插件默认关闭，启用并重启后，Agent 模式可以看到 11 个工具。普通服务器启动不追加桌面浏览器能力。首次工具调用会重新验证保存的目标，无需先打开扩展页。同一轮的操作共用连接，结束时释放，若已断开则拒绝操作。

清空实例后等待扩展点击确认。显式选中和自动识别点击都会结束等待，套接字重连后沿用选中的实例。

Windows 的支持目录为 `%LOCALAPPDATA%\AgentBrowserBridge`。用户发起连接或修复时，助手会检查当前用户的 Chrome 登记，拒绝覆盖其他来源。Windows 实例选择使用 Go 助手校验过的记录和本地命名管道。已选择源码时保留该来源，点击「从源码编译」直接运行 Go，随包安装无需 Go 或 Bash。

运行 `pnpm --filter @actspace/tool-browser test`。传输测试在 macOS 和 Linux 使用临时 Unix 套接字，在 Windows 使用随机命名管道。Windows 解压包的 `scripts/test/platform.test.mjs` 用独立清单、随包助手和合成扩展验证并发请求、选择和重连。真实 Chrome 登记、授权和页面操作需单独验收，详见 [Browser Bridge](../../../browser-bridge/README.md)。
