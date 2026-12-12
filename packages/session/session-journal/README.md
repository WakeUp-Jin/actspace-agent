# session-journal

来自其他服务的成员会话在文件头 `space.binding` 保存配对代次、归属服务、Space、成员、执行服务和实例编号。该字段只允许 `worker`，其中的 Space 编号必须与文件头一致。`space-header.test.ts` 覆盖重读、缺字段和跨 Space 拒绝。

## 会话选择和远端提交

核心编解码器校验 `session/model-set` 的独立模型选择。写 null 恢复继承。远端代理在发起请求前写入远端会话和提交号，重开时按同一提交号接着观察。代理只依赖提交记录的类型。Host 的 agent-service 注册编解码器并校验事件，代理从已校验的会话日志读取。

## 信箱领取顺序

`pendingInboxMessageIds` 保留所有未处理的信件。`claimableInboxMessageIds(target)` 只列出当前任务在该目标可领取的信件，按入箱顺序排列。普通来信与本任务的续跑通知一起排序，其他任务的续跑通知原地保留。通知归属取自续跑事件，后续尝试继承同一条链的未读通知。信箱、追加校验和重开回放共用这条规则。
