# Fixed client contracts

这里放固定 renderer 的 IPC / Projection DTO。后端插件不得携带 React、CSS、HTML 或 renderer JavaScript。

桌面和 Web 的列表从 `@actspace/client/sessions` 导入 `createSessionClock`，每个页面共享一个分钟计时器。列表只订阅显示的时间文字或当前日期，页面隐藏或最后一行卸载时停止计时。页面可见性由调用方提供，无需 React 依赖。

桌面主进程从 `@actspace/client/desktop-main` 导入需要的会话和实时处理函数。新增主进程用的函数时，在 `src/desktop-main.ts` 具名导出，并更新 `scripts/test/desktop-runtime.test.mjs` 的导出清单。开发和发布都用 `build:desktop` 生成 `desktop-main.cjs` 和独立的 `host.cjs`。会话和实时处理共用一份工具预览实现，渲染端和 Web 继续使用 `sessions`、`live` 的 ESM 入口。

HostClient 在接收会话快照时检查 `historyGeneration`，直连和转发执行相同校验。代次缺失或无效时返回 `INCOMPATIBLE_PROTOCOL`，不推进观察位置。历史代次与订阅代次独立，字段位置见 [共享契约](../../util/shared/README.md#会话历史代次)。

`ClientSessionStore` 仅合并同代的消息页。漏收回退通知后也会整体采用更高代次，忽略之后到达的旧代次响应。

服务拨号时把本机身份传给 `authenticate`，在持久化配对后安装 `setPeerHandler`。同一条 WebSocket 上，反向 `peer.request` 使用字符串编号，普通请求使用数字编号。只有共享协议列出的服务请求可以进入处理函数。

客户端调用 `client.call(method, params, undefined, { targetHostId })` 通过入口服务转发。业务方法和参数保持原形，目标在请求顶层。入口服务检查目标连接的能力，向对端发送带 `forwarded: true` 的业务请求。设备不能设置该标记，已转发的请求不能再指定目标。

HostClient 在提交凭证前核对 `actspace-host/2`、服务身份、能力和限制。桌面使用一次启动的本机令牌，其他连接使用配对码或设备令牌。同一连接上的观察请求可附带仅本地可见的 `symbol`，随通知交还监听者，便于区分转发和内部观察。观察成功后按订阅编号、代次、来源和游标接收通知，转发事件同时核对内外两层位置。收到重新同步通知后，立即丢弃对应代次。转发内层允许用最后一个游标报告重连，外层订阅仍然有效。断开后不自动重放未确认的写入。

## 工具审批展示

桌面按会话、轮次和工具调用编号恢复待答工具的展示输入。重新订阅时先恢复这些输入，再处理缓冲的开始和结果事件。实时审批和恢复卡共用预览，借手目标来自出借方已脱敏的审批资源，来源随工具条目保留。工具结束、轮次结束或取消订阅时释放输入。历史中缺失的借手目录用 `[REDACTED]` 表示，保留结果数量。
