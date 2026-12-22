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

`${path}.${process.pid}.${randomUUID()}.tmp` 零成本，应当是默认写法，并在 `finally` 中尝试清理本次 tmp（清理失败不得覆盖原始错误）。但两个调用仍可能同时读取旧快照、各自追加不同条目，最后完成的写入覆盖另一个的结果；或者 A 先发起却后 rename，“最后完成者获胜”让旧值覆盖新值。

## 3. 串行化的单位是完整 read-modify-write 事务

```text
读取当前 registry -> 校验/修复 -> 合并新条目 -> 写唯一 tmp -> 原子 rename
```

进程内用 Promise queue 或 mutex 按 registry 路径串行：

```ts
let chain: Promise<void> = Promise.resolve();
const persist = (v) => {
  const next = chain.then(() => writeUnsafe(v), () => writeUnsafe(v));
  chain = next.catch(() => {});   // 队列吞错防断链；调用方仍从 next 感知失败
  return next;
};
```

不写 `chain = next` 的原因：一次失败会让后续 `.then` 全走 reject 分支，队列永久断链。

要点：
- 可能“修复并写回”的读也是写，必须进同一队列；
- 被锁住的内部函数不要再调公开的加锁函数，否则等待自己死锁；
- 并发测试不能只断言“没报错”，要并行注册多个不同条目再确认最终文件保留全部。

## 4. 边界

进程内队列只协调同一进程。若允许多个独立进程修改同一 registry，需要文件锁、单一写入服务或数据库事务，不是继续扩大进程内 mutex。

## 5. Windows 上读的一方会让 rename 失败

第 1 节的“读者安全”在 Windows 上只对了一半：读者看不到写了一半的文件，但读者会让写者失败。

Windows 的规则是：目标文件名已经存在、并且那个文件有打开的句柄时，改名失败。句柄是谁开的、开的时候允不允许别人删都一样，所以同一个进程里自己的一次 `readFile` 也算，杀毒软件、编辑器、Agent 的读文件工具也算。带 POSIX 语义的改名可以盖掉还开着的文件，但 Node 没有用它：libuv 在 Windows 上的 `rename` 是 `MoveFileExW(…, MOVEFILE_REPLACE_EXISTING)`，被拒绝时报 `EPERM` 或 `EBUSY`（核对的是 Node 22.24.0 带的 libuv 1.51.0）。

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

验证不需要 Windows：测试里包一层 `rename`，按计数抛 `EPERM`，再临时把 `process.platform` 换成 `win32`，断言文件最终写出来；换成 `linux` 断言立刻报错、目录里没有多出临时文件（`packages/session/session-transcript/src/test/lifecycle.test.ts`）。这样测的是“重试和清理有没有接上”，Windows 本身的行为仍然只有真机和 CI 的 Windows job 能碰到。

这件事靠记是记不住的。2026-12-14 在真机上遇到后修了四处；第五处（Markdown 会话记录）是一周后 CI 的 Windows job 红了两次才发现的；同样的写法还有二十多处没有逐个看过（`docs/exec-plans/tech-debt-tracker.md`“Windows 桌面体验”）。新写原子写入时直接按上面的写法来。

## 自检

1. `grep '\.tmp'`，有几处固定 tmp 名？调用方会不会并发，是否来自不同模块？
2. 为什么唯一 tmp 解决了 `ENOENT` 仍可能丢条目？
3. 哪些看起来是“读取”的函数实际必须进写事务队列？
4. 多进程写同一文件时，当前方案缺什么？
5. 这处 rename 在 Windows 上因为目标正被读而被拒绝时会怎样：重试了吗，错误有人看得到吗，临时文件删了吗？
