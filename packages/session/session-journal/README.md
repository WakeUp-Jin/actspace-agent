# session-journal

文件头必填 `historyGeneration`。每个会话从 0 开始，分叉会话独立计数。`rewoundSessionHeader` 生成下一代文件头并检查安全整数上限。普通事件追加不修改文件头。

来自其他服务的成员会话在文件头 `space.binding` 保存配对代次、归属服务、Space、成员、执行服务和实例编号。该字段只允许 `worker`，其中的 Space 编号必须与文件头一致。`space-header.test.ts` 覆盖重读、缺字段和跨 Space 拒绝。

## 会话选择和来访调用

核心编解码器校验 `session/model-set` 的独立模型选择。写 null 恢复继承。来访调用的上下文由执行服务写入任务，只有执行服务写入请求头、工具事件和回复。

## 信箱领取顺序

`pendingInboxMessageIds` 保留所有未处理的信件。`claimableInboxMessageIds(target)` 只列出当前任务在该目标可领取的信件，按入箱顺序排列。普通来信与本任务的续跑通知一起排序，其他任务的续跑通知原地保留。通知归属取自续跑事件，后续尝试继承同一条链的未读通知。信箱、追加校验和重开回放共用这条规则。
