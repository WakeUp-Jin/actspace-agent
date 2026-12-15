# @actspace/tool-browser

浏览器工具在会话组合内执行。全局工作区插件创建共享的 `BrowserBridgeService`，提供 `actspace.host.tools.browser` 并调用 `registerBrowserMethods` 登记状态、连接、扩展目录、实例切换和安装方法。目录选择和打开操作留在客户端。业务组合启动完成时标记运行时已就绪，切换实例和重连保留此状态。断开连接时结束本轮使用并释放套接字，组合卸载时清除就绪状态。

清空实例后等待扩展点击确认。显式选中和自动识别点击都会结束等待，套接字重连后沿用选中的实例。

运行 `pnpm --filter @actspace/tool-browser test`。传输测试在 macOS 和 Linux 使用临时 Unix 套接字，在 Windows 使用随机命名管道。安装、回滚和进程清理测试使用独立的 Node 模拟进程。真实 Chrome 连接仍需验证原生宿主登记和实例所有权，Windows 目前不支持基于 POSIX 所有权的实例选择。
