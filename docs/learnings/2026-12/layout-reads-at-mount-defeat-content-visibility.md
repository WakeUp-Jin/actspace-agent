# content-visibility 的列表里，挂载时读一次布局，就把被跳过的那棵子树整个排了一遍

会话区的每一轮是 `content-visibility: auto`：视口外的轮不算样式、不排版。但每条用户消息挂载时在 layout effect 里读了一次 `scrollHeight`，浏览器为了回答这一次读取，只能把它所在的那一轮当场排出来。切换会话时的布局时间因此跟着轮数涨（20 / 50 / 100 轮约 26 / 63 / 127 毫秒），去掉这次读取后固定在 10–12 毫秒。

一句话：**在被跳过渲染的子树里读布局，读到的不是一个数，是一次对整棵子树的强制排版；想知道尺寸，等 `ResizeObserver` 通知。**

关联：`docs/histories/2026-12/20261220-1619-session-switch-no-mount-layout.md`

## 为什么会这样

`content-visibility: auto` 省掉的是「没人看的内容」的样式和布局，前提是也没人问。`scrollHeight`、`offsetHeight`、`getBoundingClientRect()`、`getComputedStyle()` 这类读取要的是准确值，浏览器只能把这个元素所在的、本来被跳过的子树算出来。每一轮里有一个这样的读取，就等于每一轮都没被跳过。

错误写法（简化）：

```tsx
useLayoutEffect(() => {
  // 每条用户消息一次；500 轮的会话，切换一次就是 500 次强制排版
  setOverflows(contentRef.current.scrollHeight > COLLAPSED_MAX_PX);
}, [content]);
```

这一次读取还有两个读代码看不出来的连带效果：

- **CSS 动画被提前建出来。** 强制算样式的时候，这一轮里每一行的入场动画（`animate-[fade-in_…]`）就建好并开始计时，用户还没看到就播完了。原来往上翻历史时旧消息不会淡入，靠的正是这次读取。去掉读取之后，动画要等这一轮第一次被渲染出来才开始，旧消息会当着用户的面淡入一遍，得另外处理（`apps/desktop/src/renderer/components/conversation/entry-animation.ts`）。
- **没人看的历史轮在打开时就全算了一遍，之后一直带着。** 500 轮的会话刚打开，每一轮都有了样式和布局，每条消息还留下一个播完的动画对象（约 1,000 个）。之后一条回复流式输出的 14 秒里，样式重算累计 640–660 毫秒；去掉读取后是 237–249 毫秒。这个差别只在历史轮还没被渲染过时有：把历史从头滚一遍，两边又一样了。

## 稳定的做法

- 会出现在 `content-visibility: auto` 容器里的组件，挂载时不读布局。要知道尺寸用 `ResizeObserver`：它在浏览器排完版之后通知；被跳过的子树不通知，等被渲染出来才通知；刚开始观察的元素只要尺寸不是零，就先通知一次。正好是「用到时才量」。
- 同类元素共用一个观察器（`UserMessage.tsx` 的 `observeContentOverflow`，`apps/desktop/src/renderer/components/messages/overflow-observer.ts` 也是这个做法）。回调里可以读这个目标的 `scrollHeight`：这时浏览器刚排完版，不会再排一次。
- 量到之前先按保守的样子排版（用户消息先按折叠高度），量到后再改状态。状态比首帧晚一帧，看不出来。不要在回调里用 `flushSync` 去追这一帧，会触发「ResizeObserver loop」的错误事件。
- 删掉一次看起来多余的读取之前，先查它有没有顺带起作用。这里它顺带把动画提前播完了。

## 怎么验证

- 看布局时间随不随条数涨：CDP 的 `Performance.getMetrics` 里的 `LayoutDuration`，或 Performance 面板里的 Layout。20、50、100 轮各量一次，线性增长就是有人在逐轮读布局。
- CPU profile 的自耗时会误导：强制排版的时间记在触发它的那个 JS 函数头上（这里是 React 提交阶段的函数），看起来像是「React 提交慢」。
- **`animationstart` 事件不能当作「动画正在播」的证据。** 被跳过的子树里，事件要等子树被渲染出来才派发，那时动画在时间线上早就播完了。这次就因此先得出过「改前改后一样」的错误结论。要判断用户看不看得见，逐帧读 `getComputedStyle(el).opacity`，或者直接截图。
- 单元测试里给 `Element.prototype` 的布局属性装上计数的 getter，断言挂载一轮时读取次数为 0（`apps/desktop/src/renderer/test/turn-entry-animation.test.tsx` 的 `mounting a finished turn reads no layout`）。

## 自检

1. 这个组件会出现在 `content-visibility: auto` 的容器里吗？会的话，挂载和每次渲染时有没有读布局？
2. 需要的尺寸能不能等 `ResizeObserver` 给？量到之前显示成什么样？
3. 要删的这次读取，有没有顺带让动画、懒加载之类的事情提前发生？删掉之后它们在什么时候发生？
