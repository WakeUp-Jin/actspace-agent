# 入场动画播完还留在元素上：留下的 transform 让滚动锚定失效，占着的合成层让文字换了抗锯齿方式

入场动画的 fill mode 写成 `both` / `forwards` 时，播完后最后一帧一直作用在元素上。看上去和没有动画一样，实际留下两样东西，各出过一次问题。

- **一个 `transform`。** 往上翻历史时，上面的轮第一次排出来、高度从占位值变成实际值，靠浏览器的滚动锚定把正在看的内容留在原处。视口上沿正好切过一张提问卡片时这一步失效，内容被整体推走（上面变高多少就推走多少）。原因不在滚动逻辑里：`rise-in` 的终点是 `translateY(0)`，播完后这一行上一直留着一个 `transform`；行里又有一个可滚动的区域（提问卡片的正文）。这两样凑在一起，Chrome 拿这一行里的内容当锚点时就不补了。
- **一个合成层。** 动画还作用在元素上，Chrome 就一直给这个元素单独留一层，层里的文字是灰度抗锯齿，别处的文字是次像素抗锯齿。打开会话时看得见的几轮、之后每一条新消息、流式回复里的每个块都这样；流式结束的那一下，整条回复的字一起换一种抗锯齿方式。

一句话：**`getComputedStyle(el).transform` 是 `matrix(1, 0, 0, 1, 0, 0)` 不等于没有 transform，动画 `finished` 不等于不再生效；入场动画的 fill mode 用 `backwards`，播完就不留在元素上。**

关联：`docs/histories/2026-12/20261222-0940-long-session-mounted-tail.md`（滚动锚定）、`docs/histories/2026-12/20261222-2340-long-session-trim-entry-animation.md`（合成层，以及改成播完不留）

## 为什么会这样

### 留下的 transform：滚动锚定失效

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

### 占着的合成层：文字的抗锯齿方式不一样

`opacity`、`transform` 的动画由合成器来播，Chrome 给动画的元素单独开一个合成层。fill mode 是 `both` / `forwards` 时动画播完还在生效，这一层就一直留着（成层原因是 `ActiveOpacityAnimation`、`ActiveTransformAnimation`）。只做透明度的 `fade-in` 也一样。

在 Linux 上量的（第一行用截图回归的固定浏览器，后两行用 Chrome 157；Windows、macOS 真机没看过）：

| 看的是什么 | 动画留在元素上 | 播完不留 |
|---|---|---|
| `?mock=long-session` 打开后（挂着 20 轮）的合成层 | 22 层，其中 10 个是消息行、1 个是吸顶提问条淡入的那一层 | 11 层，没有消息行；提问条只剩「叠在滚动内容上面」要占的一层 |
| 回复里一段纯文字，字形边上带颜色的像素 / 比背景明显深的像素 | 0 / 756（灰度抗锯齿） | 797 / 800（次像素抗锯齿） |
| 流式输出期间的合成层（200 轮历史，中位数 / 最多） | 34–35 / 51 | 14 / 22 |

读代码看不出来的地方：

- **同一个会话里两种字混着。** 没播过入场动画的历史轮不占层，是次像素抗锯齿；打开时看得见的几轮和之后的新消息是灰度的。并排看才看得出粗细不一样。
- **只改消息行不够，流式回复里的块也留着动画。** `styles/markdown.css` 给流式中的每个顶层块一个淡入，原来也是 `both`。只把消息行改掉之后量到的是：正在写的回复在流式期间是灰度的（0 / 1517），流式结束、`data-streaming` 拿掉的那一下变成次像素（1555 / 1568），整条回复的字一起变。块的淡入也改成 `backwards` 之后，每个块出现约 0.4 秒后各自换，结束时不再变。
- **截图回归看不出字的变化，看到的是另一处。** `test:visual` 用的固定浏览器（chromium-headless-shell）把所有文字都画成灰度，改前改后的截图在字形上没有差别，要看抗锯齿得用会做次像素抗锯齿的 Chrome。截图里变的是吸顶提问条四周：它的渐变底和卡片阴影原来画在淡入占着的那一层里，现在画在外面一层，合成出来的颜色差 1 级（1280×800 的图里浅色约 1,300 个像素、深色约 3,100 个；为什么正好差 1 级没有查到底）。把一个带半透明底的元素从它自己的合成层上拿下来，基线就要跟着换，不是改坏了。

## 稳定的做法

入场动画的 fill mode 写 `backwards`：开始前保持第一帧（有延迟时不会先闪一下终态），播完后不再作用在元素上，不留 `transform`，也不占层。

```tsx
const USER_MESSAGE_CLASS = "message-row user-message … animate-[rise-in_260ms_ease_backwards]";
```

```css
&[data-streaming="true"] > * { animation: md-enter-fade 420ms ease-out backwards; }
```

`pnpm check:frontend-tokens` 守着三处：`animate-[rise-in_…]` / `animate-[fade-in_…]` 不许带 `both`、`forwards`；消息行上别的名字的 `animate-[…]` 也不许；`styles/markdown.css` 里流式块的那条规则不许。

代价要知道：在做次像素抗锯齿的平台上，淡入期间这一块的字是灰度的，播完的那一下换成次像素。原来这个差别是一直留着（和别的消息不一样），现在是每次淡入结束时换一下。

（历史：2026-12-22 之前的做法是留着动画，让带位移入场的行写 `[overflow-anchor:none]` 自己退出锚点候选，浏览器改用它后面的内容当锚点，并有一条检查规则要求 `animate-[rise-in_…]` 和 `[overflow-anchor:none]` 成对出现。它只解决滚动锚定，合成层的问题还在，已经和那条规则一起删掉。确实不能把动画从元素上拿掉时，这个写法仍然可以只解决锚定那一半。）

## 怎么验证

- **把坏的对齐直接摆出来，不要靠固定步长去碰。** 原来的浏览器回归是每次滚 50px、来回 48 步，断言每一步内容位移等于滚轮距离，在有这个问题的代码上一直通过：要同时满足「视口上沿切在卡片里」和「这一帧上面的轮刚好修正高度」，50px 的步长在那份数据上碰不到，换成 100px 在第 11 格、300px 在第 6 格就碰到了（那一格内容多走了约 77px）。现在的做法（`apps/desktop/scripts/test-conversation-scroll.mjs`）是把视口上沿对到提问卡片中间，让上面的一轮变高 100px 再变回去，卡片位置不能动。
- **怀疑锚定失效时，先看视口上沿切过的是哪个元素**，再沿它的祖先读 `transform`、`overflow`、`contain`、`content-visibility`、`overflow-anchor` 的计算值。`transform` 一栏要看是不是 `none`，单位矩阵也算有。
- **有没有播完还在生效的动画，直接问浏览器。** `el.getAnimations({ subtree: true })` 只返回还没播完或者还在生效的动画，里面 `playState === "finished"` 的就是留着的那些。`test-conversation-scroll.mjs` 有一步断言会话区和吸顶提问条上这样的动画是 0 个；查之前先等正在播的播完，不然结果跟着时机变。
- **合成层用 CDP 的 `LayerTree` 数**：先 `DOM.enable` 再 `LayerTree.enable`（页面加载之前就打开的话收不到事件），`LayerTree.compositingReasons` 给出每一层为什么成层。
- **抗锯齿数像素**：截一块只有纯文字的区域，数三个通道相差很多的像素（次像素抗锯齿的字边上有彩边，灰度的没有）。两件事会让结果不对：用来截图的浏览器本身不做次像素抗锯齿；Playwright 带 `clip` 的截图会临时改视口，会话区收到一次滚动，贴底跟随就停了。后一件改用 CDP 的 `Page.captureScreenshot`（`captureBeyondViewport: false`）。
- jsdom 没有布局，也不播 CSS 动画，这一类只能在真实浏览器里测。

## 自检

1. 这个元素的入场动画 fill mode 是什么？播完后 `getComputedStyle(el).transform` 是 `none` 吗，`el.getAnimations()` 是空的吗？
2. 它会出现在靠滚动锚定保持位置的滚动容器里吗？里面有没有 `overflow: auto / scroll` 的子元素？
3. 滚动位置的回归只用了一种步长吗？要查的那种对齐，有没有一步是直接摆出来的？
4. 同一类元素是不是都改了？只改一部分，文字换抗锯齿的那一下只是换了个时间点（例如挪到流式结束时）。
