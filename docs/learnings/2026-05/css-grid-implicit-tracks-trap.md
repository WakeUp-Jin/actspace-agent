# CSS Grid 隐式 track：sidebar 折叠后看起来"没生效"的真凶

关联 history：[docs/histories/2026-05/20260526-2315-sidebar-collapse-grid-fix.md](../../histories/2026-05/20260526-2315-sidebar-collapse-grid-fix.md)

## 一句话

`grid-template-columns` 只声明**显式** track；如果子项的 `grid-column` 请求了一个不存在的列，浏览器会**沉默地**补出一条隐式 track 来满足它，看起来你的 `grid-template` 切换没生效。

## 场景

早期 SplitView 的布局问题可以缩成三个区域。侧栏、主区、右栏分别固定到下面三列。

```css
.split-view { display: grid; /* grid-template-columns 由 React 动态设置 */ }
.split-view-left  { grid-column: 1; }
.split-view-main  { grid-column: 2; }
.split-view-right { grid-column: 3; }
```

React 根据状态切换 `grid-template-columns`：

```text
左栏展开、右栏打开    <左宽> minmax(0, 1fr) <右宽>
左栏展开、右栏关闭    <左宽> minmax(0, 1fr)
左栏隐藏、右栏打开    minmax(0, 1fr) <右宽>
左栏隐藏、右栏关闭    minmax(0, 1fr)
```

折叠时 React 同时把 left pane 从 DOM 里移走，期望 main 自然占满。结果**main 居然不在最左**：

| 状态 | `grid-template-columns`（声明） | 浏览器算出的实际 columns | main 的 `left` |
|---|---|---|---|
| 展开 | `260px 1fr` | `260px 1967px` | 260 ✓ |
| 折叠（修复前） | `1fr` | `230.719px 1996.28px` ❌ | 231 ❌ |
| 折叠（修复后） | `1fr` | `2227px` ✓ | 0 ✓ |

明明声明只有一列，浏览器为什么算出两列？

## 原理：implicit grid tracks

CSS Grid 规则（[CSS Grid Layout Module Level 1 §7.4](https://www.w3.org/TR/css-grid-1/#implicit-grids)）：

> If a grid item is positioned into a row or column that is not explicitly declared by `grid-template-rows`/`grid-template-columns`, **implicit grid tracks** are created to hold it. These tracks are sized by `grid-auto-rows` and `grid-auto-columns`.

换句话说：

- `grid-template-columns` 只定义**显式** track。
- 子项的 `grid-column` 可以指向超出范围的索引。
- 超出显式网格的定位会补出隐式列，尺寸由 `grid-auto-columns`、内容和可用空间共同决定。
- 样式规则里仍写着一列，最终布局却可能有两列。检查声明值、实际列宽和元素位置。

折叠左右栏后只剩一条显式轨道，主区仍要求从第 2 条线开始。浏览器在显式列**后面**生成第 2 列，主区移入这条隐式列。空着的第 1 列仍是显式的 `1fr`。上例中它占用了约 231px，因而看起来像侧栏没有消失。

## 修复

状态少时可以为隐藏态补一组位置规则。

```css
.split-view.is-left-hidden .split-view-main  { grid-column: 1; }
.split-view.is-left-hidden .split-view-right { grid-column: 2; }
```

可行但脆弱：以后只要再加一种布局态（比如 `is-right-hidden` 或 `is-fullscreen`），就得再加一组修饰规则。

**思路 B（让 grid auto-flow 接管，最终采用）**：直接删掉所有 pane 的硬钉 `grid-column`。

```css
/* 删掉这三行 */
.split-view-left  { grid-column: 1; }
.split-view-main  { grid-column: 2; }
.split-view-right { grid-column: 3; }
```

separators 是 `position: absolute`，不占 grid 列，所以 DOM 顺序就是 grid 顺序：

| DOM 状态 | grid 子项序列 | 自动落位 |
|---|---|---|
| 展开 + right open | [left, main, right] | col 1 / 2 / 3 |
| 展开 + right closed | [left, main] | col 1 / 2 |
| 折叠 + right open | [main, right] | col 1 / 2 |
| 折叠 + right closed | [main] | col 1 |

无需为每种组合写 CSS。

## 哪些情况需要显式定位

- DOM 顺序与视觉顺序一致且隐藏的子项不占布局空间时，优先使用自动排列。
- 各布局需要重排时，可随模板切换命名区域，见[用命名区域保持焦点](../2026-07/20260705-grid-areas-layout-switch-no-remount.md)。
- 确实需要占据最后一条显式列时，用 `grid-column: -2 / -1`。负数从显式网格末端的线倒数，`-1` 是最后一条线。单独写 `grid-column: -1` 会从这条线开始向外再占一列。模板中至少要有一条显式列，并确认该位置没有与其他子项冲突。

## 怎么发现这种 bug

对照 React 状态、DOM 顺序和实际参与布局的子项。用网格覆盖层标出显式线，再看 `getComputedStyle(el).gridTemplateColumns` 和每个子项的 `getBoundingClientRect()`。对照折叠前后的位置，定位最先出现的多余轨道。

## 自检

1. 一个 grid 容器 `grid-template-columns: 100px 1fr;`，里面的子项 `grid-column: 5;` 会发生什么？
2. 为什么 CSS 不直接报错 / 拒绝把子项放到不存在的列？
3. 如何用最少改动让 `.split-view-right` 在 `is-left-hidden` 之外的任何场景都不撞坑？

<details>
<summary>答案</summary>

1. 浏览器补出第 3、4、5 列，子项落在第 5 列。补出的列怎么分配空间取决于自动列尺寸和内容。
2. 自动排列和网格外的显式定位都可以创建隐式轨道，这是合法布局。
3. 本例删除固定列号即可。若要求右栏始终占最后一条显式列，先保证模板为它留位，再用 `grid-column: -2 / -1`。

</details>
