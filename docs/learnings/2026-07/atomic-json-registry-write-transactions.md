# 原子 rename 不等于并发安全：唯一 tmp 名 + read-modify-write 串行化（含 Windows 上 rename 被读的一方拒绝）

合并自：原子写的固定 tmp 路径是并发陷阱（Kairos 通知中心二轮修复）、原子 rename 不等于并发安全的 JSON Registry。

关联：`docs/histories/2026-07/20260704-1110-kairos-notification-center.md`、`docs/histories/2026-07/20260729-1515-workspace-git-worktree-context.md`；第 5 节来自 `docs/histories/2026-12/20261214-2208-windows-compatibility.md`、`docs/histories/2026-12/20261222-0215-transcript-rename-retry.md`

## 1. 写 tmp 再 rename 只保证读者安全

读者永远只看到完整旧文件或完整新文件，但写者之间不受保护。多个写入方共用同一 tmp 路径时：

```
A: writeFile(x.tmp)   B: writeFile(x.tmp)（覆盖同一个 tmp，仍不报错）
A: rename(x.tmp, x)   成功，tmp 消失
B: rename(x.tmp, x)   ENOENT
```

症状是 `rename ENOENT` 而非“文件损坏”，容易被误判成路径/权限问题。它不需要用户狂点就能触发：一次「开启」先 `start()` 再写 `enabled=true`，紧接着「暂停」写 `enabled=false`；再叠加设置页保存 preferences，**不同模块**写同一个 `preferences.json.tmp`，并发窗口比直觉大。检查冲突时别只盯“同一个函数被并发调”，不同模块写同一个文件是更隐蔽的来源。（Kairos 的 `persistEnabled`/`kairos:write-config` 已随 v1 移除，机制仍适用。）

## 2. 唯一 tmp 名只解决 rename 冲突

`${path}.${process.pid}.${randomUUID()}.tmp` 能把并发写入各自的临时文件分开。清理只处理本次创建的文件，保留原始错误。条目是否会相互覆盖，还要看读取、合并和写回是否放在同一个队列里。

## 3. 串行化的单位是完整 read-modify-write 事务

```text
读取当前 registry -> 校验/修复 -> 合并新条目 -> 写唯一 tmp -> 原子 rename
```

进程内按目标文件路径排队。下例的 `transaction` 从读取最新状态开始，直到写回完成才释放队列。

```ts
let chain: Promise<void> = Promise.resolve();
function enqueue<T>(transaction: () => Promise<T>): Promise<T> {
  const result = chain.then(transaction);
  chain = result.then(() => undefined, () => undefined);
  return result;
}
```

调用者从 `result` 收到真实错误，队尾在两条分支上都恢复为已完成。也可以让下一项直接用 `previous.then(transaction, transaction)`，前一项失败后仍会运行。只有成功回调且拒绝一直沿链传递时，后续操作才会被跳过。参见[隐藏状态被并发回写覆盖的例子](recoverable-visibility-needs-persistent-state.md)。

要点：
- 可能“修复并写回”的读也是写，必须进同一队列；
- 被锁住的内部函数不要再调公开的加锁函数，否则等待自己死锁；
- 并发测试不能只断言“没报错”，要并行注册多个不同条目再确认最终文件保留全部。

## 4. 边界

进程内队列只协调同一进程。若允许多个独立进程修改同一 registry，需要文件锁、单一写入服务或数据库事务，不是继续扩大进程内 mutex。

## 5. Windows 上读的一方会让 rename 失败

第 1 节的“读者安全”在 Windows 上只对了一半：读者看不到写了一半的文件，但读者会让写者失败。

在 Windows 上，另一个句柄仍打开目标文件时，同目录替换可能短暂失败。同一进程的读操作也可能参与竞争。先看实际错误码和并发时序。

症状不是“文件损坏”，是“这一次没写进去”，而且往往没有报错可看：

- 只在 Windows 上、只在读和写撞上的那一小段时间里出现，Linux 和 macOS 上重现不了。
- 写入在事件监听器里时，错误交给的是 logger。Markdown 会话记录那一次，测试里没有接 logger，看到的只是“事件发了、文件一直是旧内容”，等到超时才失败，报错里没有 `EPERM`。
- 失败后目录里留下一个临时文件，没有人清（会话记录那一处是一份对话全文）。

稳定的做法是最后这一步改名走 `@actspace/shared` 的 `replaceFileWithRetry`（`packages/util/shared/src/file-replacement.ts`）：

```ts
try {
  await writeFile(tmp, content, { mode: 0o600 });
  await replaceFileWithRetry(process.platform, delay, () => rename(tmp, path));
} catch (error) {
  await unlink(tmp).catch(() => undefined);   // 清理失败不得覆盖原始错误
  throw error;
}
```

它只在 `win32` 上、只对 `EPERM` / `EACCES` / `EBUSY` 重试（隔 10、20、40、80、160 毫秒），只重复改名，不重写临时文件、不删目标文件。

在非 Windows 环境也能用注入的 `rename` 按次数抛出 `EPERM`，把 `win32` 传给重试函数，验证成功、重试耗尽和重新校验失败三个分支。模拟错误只覆盖重试逻辑，文件系统竞争还需要 Windows 验证。

排查这类失败时，把事件监听器里的写入和前台显式保存一起列入范围。验证读写竞争、临时文件清理和重试耗尽时的报错，避免只等目标文件更新而看不到真正原因。

## 自检

1. `grep '\.tmp'`，有几处固定 tmp 名？调用方会不会并发，是否来自不同模块？
2. 为什么唯一 tmp 解决了 `ENOENT` 仍可能丢条目？
3. 哪些看起来是“读取”的函数实际必须进写事务队列？
4. 多进程写同一文件时，当前方案缺什么？
5. 这处 rename 在 Windows 上因为目标正被读而被拒绝时会怎样：重试了吗，错误有人看得到吗，临时文件删了吗？
