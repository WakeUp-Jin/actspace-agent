# 长会话导航必须共享一个滚动事实源

关联 history：`docs/histories/2026-07/20260729-2355-add-conversation-turn-navigation.md`

## 是什么

长聊天界面通常同时存在三种需求：流式内容自动跟随底部、用户上滚阅读历史、通过导航刻度跳到某一轮。如果三者各自维护一套“当前是否在底部”和“当前轮次”状态，很容易出现按钮显示错误、跳转后被拉回底部或尺寸变化覆盖用户选择的问题。

更稳定的做法是让消息滚动容器成为唯一事实源：所有能力都从同一个 `scrollTop / scrollHeight / clientHeight` 和同一组 turn DOM 锚点派生状态。

## 三种状态如何关联

滚动容器每次发生滚动或尺寸变化时，统一计算。下例只说明状态关系，阈值和离底行为见[轮尾与导航规范](../../design-docs/frontend/front-轮尾与导航规范.md)。

```ts
const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
const atBottom = distanceFromBottom < 80;

stickToBottomRef.current = atBottom;
setShowScrollToBottom(scrollable && !atBottom);
setActiveTurnId(findTurnAtReadingLine());
```

- `atBottom = true`：流式内容增长可以继续贴底，回底按钮隐藏。
- `atBottom = false`：尊重用户阅读位置，回底按钮显示，内容增长不得强制滚动。
- 当前 turn：通过各 turn 元素相对于消息视口阅读基准线的位置计算，不需要复制 session 数据。

## 为什么导航锚点应该绑定 DOM turn

session event 描述的是持久化和执行事实，但导航需要的是当前渲染布局。一个 turn 可能包含折叠工具组、展开 diff、图片加载或动态 Assistant 内容，这些都会改变实际高度。

目标已挂载时，按实际锚点校正位置。目标在窗口外时，先让对应轮次进入渲染范围，待节点挂载再定位。仅用消息数量或 token 比例估算最终位置，遇到展开的长工具结果就会偏移。

## ResizeObserver 的陷阱

尺寸变化既可能来自正在流式输出，也可能来自用户展开内容。观察到 resize 后不能无条件执行滚底：

```ts
if (stickToBottomRef.current) {
  container.scrollTop = container.scrollHeight;
}

updateNavigationState();
```

顺序和条件都重要：只有用户原本贴底时才允许跟随；导航状态和按钮状态则无论是否贴底都需要更新。

## 位置变小不等于用户上滚

2026-12 补充，关联 history：`docs/histories/2026-12/20261223-0855-follow-bottom-jsdom31-cn-rewrite.md`。

「用户往上滚了」现在按方向判断：scroll 事件里的位置比上一次记下的小，而且不在底部。位置变小还有一个来源不是用户：**内容变矮**。回复里某一块渲染出来比原来矮（公式替换掉源码，矮 25px），`scrollTop` 超过了新的上限，浏览器在这一帧布局时把它收回到新的底部，对应的 scroll 事件排到下一帧才派发。

一帧里的顺序是：

```text
scroll 事件 → requestAnimationFrame → 样式和布局 → ResizeObserver → 绘制
```

所以会出现这样的时间线（数字是回放里量到的）：

```text
第 N 帧        布局：内容变矮 25px，scrollTop 9327 → 9302（浏览器收回，scroll 事件排队）
               ResizeObserver：跟随逻辑看到「已经在底部」，什么也不写
第 N+1 帧之前  内容又变高 99px
第 N+1 帧      scroll 事件：位置 9302 小于上次记下的 9327，离底 99px → 当成用户上滚，跟随停掉
```

中间那次变高没有被跟随逻辑接住，是因为它不改消息列表：回复的文字是逐字放出来的（`useSmoothText`，回复组件自己的状态，按帧往前放），这种提交不会让会话视图的 layout effect 再跑一次，只有 ResizeObserver 看得到，而 ResizeObserver 排在 scroll 事件后面。

处理函数读到的两个数都没有错，错在拿来比的「上一次位置」是更早的：中间那次收回它没有看到。

稳定的做法是让跟随逻辑把自己看到的位置也记下来。它确认在底部、或者把视图写到底部之后，记下当时的 `scrollTop`，scroll 事件拿它来比。上面的时间线里，ResizeObserver 那一步记下 9302，事件到的时候 9302 不小于 9302，不算上滚。

没有改成「看有没有输入事件（滚轮、触摸、键盘、拖滚动条）」来判断：读屏软件移动浏览位置、页内查找、焦点移到屏幕外的元素都会滚动，却没有这些输入事件，会被当成浏览器修正而拉回底部。

还覆盖不到一种顺序：变矮之后是别的代码强制了布局（收回发生在跟随逻辑之外），同一帧里内容又在一次不经过跟随逻辑的提交里变高，然后 scroll 事件先于 ResizeObserver 到。只看位置的话，这和「用户往上滚了 25px、同时内容变高」分不开。

验证要卡住顺序，不能靠流式回放碰运气（降速 4 倍时 12 遍里才出现 3 次）：

- jsdom 没有布局。单测里自己改 `scrollHeight`、`scrollTop`，按上面的顺序派发事件，见 `apps/desktop/src/renderer/test/use-conversation-scroll.test.ts`。
- 真实浏览器里，在帧回调里让内容变矮，同时发一个 `MessageChannel` 任务：这个任务排在这一帧的布局和 ResizeObserver 之后、下一帧的 scroll 事件之前，在任务里让内容变高，见 `apps/desktop/scripts/test-conversation-scroll.mjs` 最后一段。

## 覆盖层不要放进滚动内容

导航轨和回底按钮属于视口级控件。如果把绝对定位元素直接放在可滚动内容中，它可能跟随消息一起滚走。更可靠的结构是：

```txt
message viewport wrapper (relative)
├─ message scroll container
├─ turn rail (absolute overlay)
└─ scroll-to-bottom button (absolute overlay)
```

这样覆盖层相对于可视区域固定，同时消息列表仍然是唯一滚动容器。

## 核心要点

- 自动跟随、回底按钮和轮次导航必须读取同一个滚动容器。
- 用户上滚是明确意图，尺寸变化不能覆盖它。
- 位置变小不一定是用户滚的：内容变矮时浏览器会收回滚动位置，事件晚一帧到。拿来比的「上一次位置」要包含跟随逻辑自己看到的。
- 导航绑定稳定的轮次身份。定位已挂载的轮次用实际 DOM，跳到未挂载的轮次要等待挂载并校正。
- 视口级控件放在滚动容器外层的相对定位 wrapper 中。
- 嵌套工具预览仍有自己的滚动所有权，不能与外层状态混在一起。

## 自检问题

1. 内容增长时，什么条件允许界面自动滚到底部？
2. 点击历史导航后，下一次流式 resize 会不会把用户拉走？
3. 导航目标依据的是持久化事件数量，还是实际渲染后的 DOM 位置？
4. 从滚动位置的变化推断用户意图时，内容变矮、浏览器修正占位高度这两种不是用户造成的变化排除了吗？
