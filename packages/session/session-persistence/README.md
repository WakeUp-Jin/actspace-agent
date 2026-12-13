# session-persistence

## 恢复顺序

`SessionStore` 在写入前和刷盘后通知候选清单。恢复时分别记录未派发、已派发但结果未知的调用。未答的审批（包括插件自进化审批）在恢复提交后补 `permission/decided`，值为 deny，代码为 aborted。缺少末尾决定时，下次只补未答的请求。见 `src/test/recovery-fork.test.ts`。
