# 入场动画播完留下的 transform，会让里面带滚动区域的行当不了滚动锚点

往上翻历史时，上面的轮第一次排出来、高度从占位值变成实际值，靠浏览器的滚动锚定把正在看的内容留在原处。视口上沿正好切过一张提问卡片时这一步失效，内容被整体推走（上面变高多少就推走多少）。原因不在滚动逻辑里，在入场动画：`rise-in` 的终点是 `translateY(0)`，fill mode 是 `both`，播完后这一行上一直留着一个 `transform`；行里又有一个可滚动的区域（提问卡片的正文）。这两样凑在一起，Chrome 拿这一行里的内容当锚点时就不补了。

一句话：**`getComputedStyle(el).transform` 是 `matrix(1, 0, 0, 1, 0, 0)` 不等于没有 transform；带着它、里面又有滚动区域的行，要自己退出滚动锚点的候选。**

关联：`docs/histories/2026-12/20261222-0940-long-session-mounted-tail.md`

## 为什么会这样

三个条件同时成立才会出现，单看哪一个都没有问题：

1. 滚动容器开着滚动锚定（`overflow-anchor: auto`），上面的内容在这时变高或变矮。
2. 视口上沿切过的那一行带着 `transform`。动画播完后不会自己消失：fill mode 是 `both` 或 `forwards` 时，最后一帧一直作用在元素上，哪怕它是 `translateY(0)`。
3. 这一行里有嵌套的滚动容器（`overflow-y: auto`，内容没溢出也算）。

在 Chrome 157 上逐个去掉条件量的（视口上沿切在卡片中间，上面插入 100px）：

| 改动 | 位置补不补 |
|---|---|
| 不改 | 不补，卡片被推走 100px |
| 行上 `animation: none`（`transform` 变回 `none`） | 补 |
| 行的 fill mode 改成 `backwards`（播完后 `transform` 是 `none`） | 补 |
| 卡片正文 `overflow: visible`（没有嵌套滚动容器了） | 补 |
| 只给卡片正文写 `overflow-anchor: none` | 不补 |
| 行上写 `overflow-anchor: none` | 补 |

只验证到这一层，没有去读 Chromium 的源码确认它在哪一步放弃的。

读代码看不出来的地方：

- **受影响的只是一部分行。** 每一轮是 `content-visibility: auto`，没被渲染过的历史轮，入场动画在挂载约 300 毫秒后被关掉（`apps/desktop/src/renderer/components/conversation/entry-animation.ts`），不留 `transform`。留着的是播过动画的行：打开会话时视口附近的几轮，和之后每一条新消息。所以现象是「有的提问卡片会、有的不会」，很像偶发。
- **只做透明度的动画没有这个问题。** `fade-in` 不碰 `transform`，回复、思考块都不受影响。
- **改关键帧的终点没有用。** 终点写 `transform: none`、或者干脆不写 `transform`，重新播一遍之后计算值还是 `matrix(1, 0, 0, 1, 0, 0)`：只要动画动过 `transform`、播完后还作用在元素上，留下的就是一个单位矩阵，不是 `none`。

## 稳定的做法

带位移入场的行自己退出锚点候选，浏览器会改用它后面的内容当锚点：

```tsx
const USER_MESSAGE_CLASS = "message-row user-message … animate-[rise-in_260ms_ease_both] [overflow-anchor:none]";
```

`pnpm check:frontend-tokens` 有一条规则守着：同一个类名字符串里有 `animate-[rise-in_…]` 就要有 `[overflow-anchor:none]`。

另一条路是不留 `transform`：fill mode 改成 `backwards`，或者播完把 `animation` 拿掉。它更彻底，但这些行会在动画播完后离开合成层，文字的抗锯齿方式跟着变，要另外量、另外定（性能待办的 C6）。两条路不要混着用：真把动画拿掉了，就把 `[overflow-anchor:none]` 和检查规则一起删掉。

## 怎么验证

- **把坏的对齐直接摆出来，不要靠固定步长去碰。** 原来的浏览器回归是每次滚 50px、来回 48 步，断言每一步内容位移等于滚轮距离，在有这个问题的代码上一直通过：要同时满足「视口上沿切在卡片里」和「这一帧上面的轮刚好修正高度」，50px 的步长在那份数据上碰不到，换成 100px 在第 11 格、300px 在第 6 格就碰到了（那一格内容多走了约 77px）。现在的做法（`apps/desktop/scripts/test-conversation-scroll.mjs`）是把视口上沿对到提问卡片中间，让上面的一轮变高 100px 再变回去，卡片位置不能动。
- **怀疑锚定失效时，先看视口上沿切过的是哪个元素**，再沿它的祖先读 `transform`、`overflow`、`contain`、`content-visibility`、`overflow-anchor` 的计算值。`transform` 一栏要看是不是 `none`，单位矩阵也算有。
- jsdom 没有布局，也不播 CSS 动画，这一类只能在真实浏览器里测。

## 自检

1. 这个元素的入场动画改不改 `transform`？播完后 `getComputedStyle(el).transform` 是 `none` 吗？
2. 它会出现在靠滚动锚定保持位置的滚动容器里吗？里面有没有 `overflow: auto / scroll` 的子元素？
3. 滚动位置的回归只用了一种步长吗？要查的那种对齐，有没有一步是直接摆出来的？
