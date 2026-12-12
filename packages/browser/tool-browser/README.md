# @actspace/tool-browser

浏览器工具在会话组合内执行。全局工作区插件创建共享的 `BrowserBridgeService`，提供 `actspace.host.tools.browser` 并调用 `registerBrowserMethods` 登记状态、连接、扩展目录、实例切换和安装方法。目录选择和打开操作留在客户端。业务组合启动完成时标记运行时已就绪，切换实例和重连保留此状态。断开连接时结束本轮使用并释放套接字，组合卸载时清除就绪状态。

运行 `pnpm --filter @actspace/tool-browser test`，传输测试需要临时 Unix 套接字。
