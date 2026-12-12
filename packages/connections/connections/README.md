# @actspace/connections

全局插件 `actspace.connections` 管理配对、连接、手、服务器成员和单跳转发。通过 `actspace.host.connections` 接收服务目录、代次、设置和业务服务查询入口。设备凭据由设置服务管理，连接目录只保存连接信息。

- `registry.ts` 使用 HostClient 和 `actspace-host/2`。重连后按新握手的能力调用，不重试已发的写操作。
- `forward.ts` 为每个下游视图建立独立上游订阅。撤订核对连接、本地编号和代次。外层使用入口 epoch，保留来源 Host、来源 epoch 和原游标。快照和实时输出起点答复前，单个订阅最多暂存 4096 条或 8 MiB。断线、溢出、撤订和插件卸载均释放上游。
- `forward-ownership.ts` 按下游连接分发名册、Space 列表和单个 Space 的变化。共用上游连接时，各端分别读取快照，最后一个监听者退出才撤掉对应的上游监听。语音、文件写入和上传进度也按发起连接隔离。
- `server-agents.ts` 和 `hand-directory.ts` 提供远端运行器、Space、手的端口。反向请求只在核对 Space 成员后交给本机入口。
- `model-sources.ts` 只向界面返回模型选择和可用性。写入由目标服务的模型插件按目标版本完成，进度只回到发起连接。

运行 `pnpm --filter @actspace/connections test`。测试使用临时目录和内存上游。
