# @actspace/connections

全局插件 `actspace.connections` 管理配对、连接、手、服务器成员和单跳转发。通过 `actspace.host.connections` 接收程序版本、代次、设置和业务服务查询入口。设置服务的 `remote` 端口将连接清单和设备凭据引用放在同一版本提交。配对验证在写入队列之外进行。新增、移除和手的开关在提交后更新内存和通知。

- `registry.ts` 使用 HostClient 和 `actspace-host/2`。预检、认证及重连都使用启动入口提供的程序版本。重连后按新握手的能力调用，不重试已发的写操作。
- `forward.ts` 为每个下游视图建立独立上游订阅。撤订核对连接、本地编号和代次。外层使用入口 epoch，保留来源 Host、来源 epoch 和原游标。快照和实时输出起点答复前，单个订阅最多暂存 4096 条或 8 MiB。重同步复用来源最后的游标。撤订失败立即停发，在原连接上重试释放，换代后丢弃旧连接的记录。
- `forward-ownership.ts` 按下游连接分发名册、Space 列表和单个 Space 的变化。共用上游连接时，各端分别读取快照，最后一个监听者退出才撤掉对应的上游监听。语音、文件写入和上传进度也按发起连接隔离。
- `server-agents.ts` 和 `hand-directory.ts` 提供远端运行器、Space、手的端口。业务组合就绪时首次同步名册和成员并订阅后续变化。反向请求只在核对 Space 成员后交给本机入口。
- `model-sources.ts` 只向界面返回模型选择和可用性。写入由目标服务的模型插件按目标版本完成，进度只回到发起连接。

运行 `pnpm --filter @actspace/connections test`。测试使用临时目录和内存上游。
