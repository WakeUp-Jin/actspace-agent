# @actspace/host-methods

全局服务插件用 `install(registry, on => …)` 登记 Host 方法。方法名、调用策略、版本要求和参数、返回类型来自 `@actspace/shared/host-protocol`。服务通过 `actspace.host.methods` 提供登记表。会话插件只提供业务端口。

- 每项登记含字段检查和处理函数。字段名末尾的问号表示可选，空对象禁止额外字段。配置写入自动要求 `expectedRevision`。
- `commitDomain` 在设置写入队列内检查版本。订阅、自进化设置和连接偏好暂存到发布时。插件包开关另传包名和目标状态，写入可恢复记录后才执行编辑。配对只在远端验证后进入同一写入队列。
- 重名或登记失败时倒序撤销本次已登记的方法。把返回的注销函数交给插件的 effect。
- 通过 `publish` 发 Host 主题事件。进度和音频等私有数据须指定发起连接。连接关闭时释放资源，依赖响应的事件用 `afterReply`。
- 模型插件校验输入并执行本地写入。连接插件用 `bindModelRoute` 接入口设备的远端请求，目标端按自己的设置版本提交。

运行 `pnpm --filter @actspace/host-methods test` 验证参数检查和部分登记失败后的清理。
