## [2026-12-19 22:25] | Task: 两条偶发失败的用例改成等到条件成立

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 没有单独的指令。维护任务里两个 PR 的 CI 各红在一条和改动无关的用例上：#183（飞书 SDK 改成用到时加载）红在 Space 包的 `server-member.test.ts`，#182（脚本测试不再跑两遍）红在 `desktop-forwarding.test.mjs`。两条之前都被记过「偶发，没查原因」。

### 🛠 Changes Overview

**Scope:** `packages/space/space/src/test/server-member.test.ts`、`scripts/test/desktop-forwarding.test.mjs`、`docs/exec-plans/tech-debt-tracker.md`

**Key Actions:**

- **`server-member.test.ts`**「…follows a roster rename…」：改名之后原来固定等 20 毫秒再检查，改成轮询到成员的显示名变成新名字（`vi.waitFor`，和同一个文件里「服务器去掉模型后成员变成手」那条的写法一样）。
- **`desktop-forwarding.test.mjs`**「a stalled child and shell…」：等子进程拿到数据目录锁的那个循环，读到「锁冲突」当作「还读不出来」，继续等；别的错误照旧抛。
- **技术债**：删掉 12-16 登记 `server-member` 的那一行；12-13「全量测试在负载下偶发超时」那一行去掉 `server-member` 的半句，另外三个文件的超时还留着。

### 🧠 Design Intent (Why)

两条用例的等待方式都和被测代码的实际行为对不上，机器一忙就红。

**`server-member`**：名册里服务器 Agent 改名后，Space 服务另起一次保存，把成员记录里存的显示名改掉（`#syncServerName` 里的 `void this.#mutate(...)`）。调用方没有东西可以 await。用例等 20 毫秒就读，写盘超过 20 毫秒，读到的就是旧名。

同一个文件里另外两处 20 毫秒（服务器被移除之后）没有改。那两处是等一下再确认「成员还在」，等得再久结论也不变，不会因为机器慢而失败。

**`desktop-forwarding`**：服务进程拿数据目录锁分两步，先建锁目录，再往里写 `owner.json`。`readHostOwner` 读到「目录在、`owner.json` 读不出来」会报锁冲突。这是有意的：锁没写完也算占着，`admin-release.test.ts` 有用例守着。用例每 50 毫秒读一次，正好读在两步之间就拿到冲突，直接失败。对这个循环来说，冲突只表示持有者还读不出来，下一次再读就有了。

超过 10 秒还读不到持有者，后面的断言照旧失败，所以子进程真的没拿到锁不会被放过。

没有改产品代码：

- 产品里对这个窗口已经有处理。一次性命令（`model-command.ts`）拿锁遇到冲突会重试，注释写的是「另一个命令可能还在写持有者记录」；桌面端停服务时读持有者失败当作没读到。
- 把拿锁改成一步到位（比如先在临时目录里写好 `owner.json`，再整个改名成锁目录）能消掉这个窗口。那是改会话写锁的协议，要在三个平台上验，不属于修用例。

### 验证

- **`server-member`**：在 `#syncServerName` 的保存前临时加 100 毫秒延迟。旧用例失败，和 CI 上同一行、同一句（第 125 行，`expected '测试服' to be '新名字'`）；新用例通过。去掉延迟后整个文件 10 条通过。
- **`desktop-forwarding`**：在构建产物的 `writer-lease.js` 里，建锁目录和写 `owner.json` 之间临时加 300 毫秒延迟。旧用例失败，和 CI 上同一个错误（`SESSION_WRITER_LOCKED`，「数据目录锁冲突，无法确认或替换持有者。」）；新用例通过，两个时限分别是 15,012 毫秒和 35,016 毫秒，都在断言的范围里。去掉延迟后再跑一次通过。
- 两处临时延迟都已恢复，没有进仓库。
- `pnpm lint`、`pnpm check:docs`、改过的技术债文档的 markdownlint：通过。

### Unverified & Leftovers（未验证与遗留）

- 修之前在 CI 上多久红一次没有统计。已知的记录：`server-member` 在技术债里登记过两次（12-13、12-16），加这次 #183；`desktop-forwarding` 在 #176 的描述里记了 12-14、12-18、12-19 三次，加这次 #182。
- #176 在它自己的分支上给 `desktop-forwarding` 这条登记了一行技术债，还没合。两个 PR 都合进去之后那一行可以删。
- 12-13 那一行里另外三个文件的超时（`driver.test.ts`、`evolution-history.test.ts`、`refresh.test.ts`）没有查。

### 📁 Files Modified

- `packages/space/space/src/test/server-member.test.ts`
- `scripts/test/desktop-forwarding.test.mjs`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261219-2225-flaky-test-waits.md`
