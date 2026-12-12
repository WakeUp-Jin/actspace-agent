# Fixed client contracts

这里放固定 renderer 的 IPC / Projection DTO。后端插件不得携带 React、CSS、HTML 或 renderer JavaScript。

HostClient 在提交凭证前核对 `actspace-host/2`、服务身份、能力和限制。桌面使用一次启动的本机令牌，其他连接使用配对码或设备令牌。观察成功后按订阅编号、代次、来源和游标接收通知，转发事件同时核对内外两层位置。断开后不自动重放未确认的写入。
