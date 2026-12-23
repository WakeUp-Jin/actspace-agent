# Cordis dispatch 返回 callback 后为什么必须复用同一个参数数组

## 问题

直接调用 `ctx.parallel()` 时，Cordis 会完成事件名解析、scope 过滤和 listener 参数传递。为了逐 listener 隔离异常，调用方有时会先执行 `ctx.events.dispatch("emit", args)` 获取 callback，再自行调用它们。这里最容易犯的错误是重新切片参数，导致 listener 收到 `undefined` 或 scope carrier。

## 关键语义

在当时的手动派发实现中，`events.dispatch()` 会原地消费参数数组，先移除可选 carrier 和事件名，再把余下的参数交给监听者。下面演示这个调用约定。

```ts
const args = [carrier, "session/event", payload]
const callbacks = ctx.events.dispatch("emit", args)
const results = await Promise.allSettled(
  callbacks.map(async callback => callback(...args)),
)
```

不要把数组复制后交给 `dispatch`，再用未被消费的原数组调用 callback；那会把 carrier 和事件名误传给业务 listener。也不要在 `dispatch` 之后再次 `slice(1)` 或 `slice(2)`；此时它们已经被移除了。

## 同步抛错也需要隔离

`callbacks.map(callback => callback(...args))` 中第一次同步抛错就会打断遍历，外层 `allSettled` 接不到完整数组。示例里的异步包装将每个同步异常转成对应的 rejection。

当前通知直接在注册时用 `containNotification(ctx, listener)` 隔离和记录异常。必须成功的持久化屏障调用 `session.checkpoint.flush()` 并等待结果。具体约定见[事件与通知](../../design-docs/agent-plugin-runtime/agent-spec-cordis-event-abi-and-eventhub-retirement.md)。

## 自检

- 传给 `dispatch` 和随后展开给 callback 的是否是同一个数组对象？
- 测试是否使用真实 Cordis Context，而不只是不会修改数组的 Map mock？
- scope carrier、全局 listener 和父子 scope listener 是否都有覆盖？

来源：[Session 事件持久化重构 history](../../histories/2026-09/20260920-2335-session-event-persistence.md)。
