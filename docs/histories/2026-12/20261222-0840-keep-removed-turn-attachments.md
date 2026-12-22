## [2026-12-22 08:40] | Task: 编辑重发移除的轮次，附件照设计文档留着

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> （问的是：编辑重发会把后面的轮次移除，这些轮次里随消息上传的图片和文件，现在是下次启动后解除绑定、满 24 小时删掉，设计文档写的却是不清理，照哪个来。）照设计文档留着，改代码（这些附件一直占磁盘）。

### 🛠 Changes Overview

**Scope:** `packages/host/agent-host`（`plugins/tasks.ts`、`uploads.ts`、两份测试、README）、`scripts/test/host-process.test.mjs`、文档。

**背景：** 随提问上传的图片和文件存在 `host-uploads/<上传 id>/`，状态文件里记着它绑定在哪次提交上（pin），有 pin 的附件不会被清理。编辑重发把被编辑的那一轮和之后的轮次移除，这些轮次的任务从任务账本里消失。在这之前，`tasks.submit` 在回退之前把这些任务的附件放回待核对名单（`uploads.unsettle`），下一次 Host 启动核对时发现任务不在账本里，解除绑定，之后的清理把创建满 24 小时的删掉。这个结果不是谁定的：启动核对比编辑重发早，两者凑到一起才有；2026-12-21 修启动慢时（`20261221-1558-attachments-settled-at-submit.md`）为了不改变结果才加了 `unsettle`，并登记成要用户定的事。[编辑重发的设计](../../design-docs/agent-runtime/agent-edit-resend-rewind.md)第 6 节写的是不清理，因为 `recovery/` 里的归档日志还引用它们。

**Key Actions:**

- **`tasks.submit` 不再把被移除轮次的附件放回名单**：去掉回退之前的 `uploads.unsettle` 调用和只给它用的 `rewoundUploadIds`。任务被接纳后附件就从名单里拿掉了（`uploads.confirm`），不在名单上的附件启动时不读、清理时不碰，所以绑定一直留着。
- **`HostUploads.unsettle` 删掉**：没有别的调用方。
- **测试**：
  - `upload-settlement.test.ts`（经过真的 `tasks.submit`）：原来那条「编辑重发后，下次启动核对被移除轮次的附件并解除绑定」换成「名单是空的，下次启动不核对，一天之后这三个附件的内容还读得出来」。「编辑被拒绝」那条，原来期望下次启动核对被拒绝的提交和本来要移除的那个任务，现在只核对被拒绝的提交，并多断言一条：被拒绝的提交带的新附件解除了绑定。
  - `uploads.test.ts`：用到 `unsettle` 的那条改成只经过「另一次提交又绑定了同一个附件」这一条路；「没有任务的附件满一天删掉、名单清空」这几句断言留着，换成一个提交没成功的附件来走。
  - `scripts/test/host-process.test.mjs`（真的 Host 进程）：第一轮带一个附件，编辑重发把这一轮移除，停掉 Host 再启动，用另一台设备的连接 `artifacts.read` 这个附件，内容还在。
- **文档**：编辑重发的设计第 2 节的表和第 6 节写明上传的附件也留着、为什么留得住；`agent-host` 的 README；性能清单已完成的「启动 S7」一行；技术债表那一条换成还剩的一种情况。

**在改之前的代码上：** `upload-settlement.test.ts` 的两条失败（编辑重发之后名单上有两个附件；被拒绝的编辑让下次启动多核对一个任务）。进程测试在 Host 重启之后的 `artifacts.read` 上失败（`Host operation failed`），也就是被移除轮次的附件重启后就读不到了，不用等到满 24 小时被删。

### 🧠 Design Intent (Why)

- **为什么只是不放回名单，不另外记一个「留着」的标记。** 2026-12-21 之后附件要不要核对只看它在不在名单上，被接纳过的不在名单上，本来就不会再被读。原来的结果靠的是编辑重发时主动放回名单这一步，去掉这一步就是「留着」，不用新的状态。规则变成：任务被接纳过，附件的绑定就一直留着，任务后来被编辑重发移除也一样。
- **附件还在名单上、任务却已经被移除的情况没有处理。** 启动核对把名单上的附件对着任务账本查，任务不在账本里的解除绑定，分不出「被编辑重发移除」和「提交没成功」。被移除轮次的附件会在名单上，有两种情况：
  - 名单没有或者读不出来，这时所有附件都重新核对一遍。会走到这里的是升级前的数据头一次启动，和名单文件丢了。前一种里，会被解除绑定的只有升级前最后一次运行期间移除的轮次，旧版本下一次启动本来也会解除。后一种，名单是原子写入的（临时文件、`fsync`、改名），正常使用不会丢。
  - 任务被接纳后把附件从名单里拿掉的那次写盘失败了（`uploads.confirm` 失败不让提交失败，附件留在名单上等下次启动），Host 重启之前这一轮又被编辑重发移除。

  要分得出来，得去归档日志里找这次提交（启动时多读和日志一样大的文件），或者每个附件多写一次状态文件，为这两种情况不值得。登记在技术债表。
- **改了三条已有用例的期望，不是放宽。** 这三条守的是原来的结果，用户定了要换成另一个结果。换掉之后每条还在守一件事，其中一条多了一句断言。
- **没有写发布记录。** 被移除的轮次在界面上找不回，它们的附件用户本来就看不到，变化只在磁盘占用和排查时能不能读到。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 本地只在 Linux 上跑过。`@actspace/agent-host` 的包测试在 CI 里还会在 Windows 上跑；进程测试在 CI 里只在 Ubuntu 上跑。
  - 没有在桌面端（Electron）里走一遍带附件的编辑重发再重启。改动只在 Host 的 `tasks.submit` 里，桌面端发出的请求没有变。
- **行为上的变化**：
  - 被编辑重发移除的轮次，附件一直留在 `host-uploads/` 里，没有清理的入口（Host 也没有删除会话的方法，只有归档）。会话的设备知道附件 id 的话，`artifacts.read` 还能读到它。
  - 编辑重发之后的下一次启动，不再在就绪之前把这个会话打开一次（2026-12-21 那次改动「行为上的变化」里的第一条不再成立）。
  - 带附件的轮次被编辑重发移除时，提交少一次落盘写（不再写名单）。
- **已知的边角**：
  - 2026-12-21 到这次改动之间的版本里做过的编辑重发，附件已经被放回了名单，升级之后的第一次启动仍然会解除绑定。
  - 一个附件的所有绑定都属于被移除的任务，之后又被另一次提交绑定、而那次提交没成功：它回到名单上，下次启动所有绑定都对不上，会被解除。桌面端每次提交都重新上传（编辑重发也是把原附件读出来再传一份新的），不会复用旧的上传 id，走不到这里。
- **遗留**（`docs/exec-plans/tech-debt-tracker.md`「Agent 存储遗留」）：附件还在名单上时任务被移除（名单没有或读不出来；拿掉名单的那次写盘失败），启动核对仍然会把被移除轮次的附件解除绑定。

### 📁 Files Modified

- `packages/host/agent-host/src/plugins/tasks.ts`
- `packages/host/agent-host/src/uploads.ts`
- `packages/host/agent-host/src/test/upload-settlement.test.ts`
- `packages/host/agent-host/src/test/uploads.test.ts`
- `packages/host/agent-host/README.md`
- `scripts/test/host-process.test.mjs`
- `docs/design-docs/agent-runtime/agent-edit-resend-rewind.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
