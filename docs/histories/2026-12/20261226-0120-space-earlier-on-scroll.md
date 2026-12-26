## [2026-12-26 01:20] | Task: Space 标签里更早的内容改成往上滚就接上，去掉「加载更早的」按钮；修 Windows 上的一条测试

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM，4 核）`

### 📥 User Query

> 这个是什么意思？要手动点击？这个我不喜欢，谁会去手动点击加载更早，大家都是向上滑动的，这个设计很槽糕

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer）、`packages/shell/tool-shell`（测试）、`scripts`、`docs`

**Key Actions:**

- **去掉按钮，往上滚就接上**（新文件 `use-earlier-on-scroll.ts`，`SpaceSessionView.tsx`）：往上滚到离顶部不到一屏（至少 240px）时接上更早的内容，和主会话区同一个距离；已经在顶部或内容不满一屏时，滚轮往上、`↑`、`PageUp`、`Home` 也触发。先挂已经读到的，都挂完才向服务读上一页，连读的规则不变（读到流多出一块为止，最多 12 页）。
- **视图留在原处**：记下屏幕上最靠下一块的位置，前面的内容变了之后按位移补滚动位置；那一块被重建了就按消息流底边补；在最顶上补不下去的部分欠着，等前面有了内容再补。
- **读失败**：不自动再试，顶上显示「更早的消息读取失败」和「重试」。`space-store.ts` 的 `loadEarlier` 改成返回这一页有没有并进来。
- **Windows 测试**（`node-ports.test.ts`）：CI 的 Windows 任务在「reports the command's own process to the gate」上失败。Git Bash 的 `$$` 打印的是 MSYS 自己的 pid，不是传给排队闸门的 Windows pid。这条断言只在非 Windows 上比对，Windows 上仍然检查闸门收到了一个 pid、开始和结束各通知一次。实现没改（Windows 上排队本来就是关的）。
- **守卫**：`space-tab-mounts-tail` 加两条测试：打开标签不读更早的页；一次最多连读 12 页。把对应实现拿掉后两条都失败过。

### 🧠 Design Intent (Why)

**为什么只在用户往上滚时触发，不用「顶部哨兵进视野就读」。** Space 的一页是 100 条事件。内容不满一屏时哨兵一直在视野里，会一页接一页读下去；一个只有几封信的标签，打开就要读几十页。动态面板用哨兵是因为它一页就是一屏多的行。这里改成看滚动方向：打开标签、内容变短都不读，用户往上滚才读。

**为什么位置按「屏幕上最靠下的一块」记。** 试过记最上面一块：读回的一页常并进它里面（同一轮的前半段），它自己变高，按它的顶边补会偏 20 px 左右。最靠下的一块离变动最远。真实窗口里还看到最前面半截的一轮补齐后整轮重建，记着的节点没了，所以加了按消息流底边补的后手。

**为什么加载那一行一直占位。** 读的时候才出现的话，停在顶部的内容会被它顶下去一行，读完又弹回来。

### 实测

真实的 Electron 窗口（开发构建，Linux 4 核），两个成员各攒了 8 轮重的对话（每轮约 7000 px 高），重新加载后每个标签只有最后一页。鼠标滚轮每次往上 300 px，每次之后量最后一块在屏幕上的位置。

| 场景 | 结果 |
|---|---|
| 已经读到、只是没挂的内容（不用读） | 滚到离顶部不到一屏时挂上，屏幕上的内容没有跳动，没有超过 50 毫秒的长任务 |
| 要向服务读（成员乙，70 次滚轮） | 读了两次，每次出现「正在加载更早消息…」，读回后内容接在上面，最后一块只移动了滚轮那一步。在最顶上读的那一瞬间内容上移 28 px（最上面的时间分隔行随读回的内容挪走了），读完补回。读页时有 53–72 毫秒的长任务 12 个 |
| 内容不满一屏的标签（成员甲，打开时只有一封信和一句回复） | 滚轮往上一下开始读；读回 7000 px 的内容后，原来的内容落在屏幕底部（内容比一屏短，没法留在原来的高度） |

### Unverified & Leftovers（未验证与遗留）

- **未验证**：macOS 触控板。惯性滚动和顶部回弹时触发是否正常、接上内容时惯性会不会被打断，只能在 Mac 上看。Linux 上用的是鼠标滚轮事件。
- **未验证**：读失败后的「重试」只有组件测试，真实窗口里没造出读失败。
- **遗留**：读一页时主线程有 50–120 毫秒的长任务（并入 100 条事件、重算流、挂上新的一段），往上滚的过程中会掉一两帧。没有处理。
- **遗留**：侧边对话（`SideChatView.tsx`）还有一个「加载更早的消息」按钮，是原来就有的，这次没动。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/{use-earlier-on-scroll.ts,SpaceSessionView.tsx,space-timeline.ts,use-timeline-tail.ts}`
- `apps/desktop/src/renderer/components/space/model/space-store.ts`
- `apps/desktop/src/renderer/test/{space-earlier-on-scroll,space-session-tail,space-session-flow}.test.tsx`、`space-model-store.test.ts`
- `packages/shell/tool-shell/src/test/node-ports.test.ts`
- `scripts/perf-guards.json`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`、`docs/exec-plans/{perf-backlog.md,tech-debt-tracker.md}`、`docs/releases/feature-release-notes.md`
