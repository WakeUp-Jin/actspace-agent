# 动画规范

管动画怎么写才不费 CPU，重点是**一直循环的动画**：加载圈、光环、扫光、呼吸点。时长、缓动和减少动态见[视觉 token](front-视觉token规范.md) §10；Space 里有哪些动画见 [Space 界面规范](../多智能体协作/front-space-V1-界面规范.md)。

## 1. 为什么要管

看起来都是在转，浏览器做的事可以差很多：

| 写法 | 每一帧做什么 |
|---|---|
| 改渐变角度、背景位置、阴影、宽高、颜色、自定义属性 | 界面线程重算样式，重画这个元素，再交给 GPU 进程合成 |
| 改 `transform`、`opacity` | 元素只画一次；之后搬动画好的那张图，由合成器完成 |

循环动画只要在屏幕上，就每秒重复几十次，和界面有没有新内容无关。元素再小也一样：开销主要看每秒动多少次，和大小、个数关系不大。

Space 头像的光环原来改的是渐变角度。7 个光环加扫光、状态点的画面里（2026-12-25，开发模式，120Hz 外接屏，中位数）：

| 光环写法 | 界面进程 CPU | GPU 进程 CPU |
|---|---|---|
| 改渐变角度 | 19.5% | 20.0% |
| 转画好的图 | 6.4% | 19.9% |
| 没有光环 | 3.3% | 8.5% |

两种光环逐像素比较看不出区别。GPU 进程没有降：只要画面在动，每一帧就要合成一次。同一画面几次测量会差 2–3 倍，数字只看量级。

要降 GPU 进程，只能让画面少动几次。独立页面里只放 7 个光环（2026-12-25，60Hz 屏，各测 3 次取中位数）：连续转时 GPU 进程 19.1%，用 `steps()` 降到每秒约 12 格时 6.0%，不转时 0.2%。同屏还有别的连续动画时，只降其中一个省不到这么多。光环选了每秒约 12 格。

## 2. 循环动画的规则

1. `infinite` 动画的关键帧里只写 `transform`、`translate`、`rotate`、`scale`、`opacity`。`pnpm check:frontend-tokens` 会拦其他属性。
2. 不用 `@property` 加自定义属性做循环动画。它能让渐变平滑变化，代价是每一帧都重画。
3. 循环动画只在状态进行时存在。状态结束就卸掉元素或去掉动画，不用 `opacity: 0` 藏着继续跑。
4. 不用 `requestAnimationFrame`、定时器加 `setState` 做循环动画，也不用 `element.animate()` 循环改会重画的属性。这几种检查脚本看不到，靠评审。
5. 会长时间挂在屏幕上的装饰性动画（运行中的光环这一类）用 `steps()` 降到每秒约 12 格，不连续转。
6. 只播一次的短动画（高亮闪一下、淡入）不受第 1 条限制。

## 3. 常见效果怎么写

**转动的渐变光环**：外层不动，只负责裁出细边；里层是画好的渐变，只转它。

```css
.ring {
  position: absolute;
  inset: -3px;
  padding: 1.5px;            /* 环的粗细 */
  overflow: hidden;
  border-radius: 9px;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
}
.ring::before {
  content: "";
  position: absolute;
  inset: -25%;               /* 比外层大一半，转到 45° 时四个角也盖得住 */
  background: conic-gradient(transparent 0 50%, var(--act-color-operational) 100%);
  animation: ring-spin 2.4s steps(29) infinite;   /* 每秒约 12 格 */
}
@keyframes ring-spin { to { transform: rotate(360deg); } }
```

不要这样写：

```css
background: conic-gradient(from var(--angle), …);
@keyframes ring-spin { to { --angle: 360deg; } }   /* 每一帧重画 */
```

mask 要放在不动的外层。放到转的那一层上，露出来的边会跟着转，方形头像的环就歪了。现成的例子是 `styles/space.css` 的 `.space-avatar-ring`。

- **普通加载圈**：`animate-spin`，不自己写。
- **文字扫光**：移动一个窗口，里面的高亮文字反向移动，见 `styles/base.css` 的 `.tool-log-shimmer`。不动 `background-position`。Space 两层都用 `2s steps(48)`，每秒 24 格。用 `IntersectionObserver` 观察静止的底字，离屏或窗口隐藏时移除两层动画，重新可见时对齐文档时间轴。
- **呼吸点**：`opacity`、`scale`，或 `animate-pulse`。
- **发光变强变弱**：把阴影画在单独一层上，只动那一层的 `opacity`。

## 4. 检查和守卫

- `pnpm check:frontend-tokens` 扫描 `apps/desktop/src/renderer` 和 `apps/web/src` 的全部 CSS，以及组件里的 `animate-[…_infinite]`。报错写明是哪个动画、每一帧在改什么。循环动画找不到关键帧时也报错。
- 规则的测试在 `scripts/test/frontend-design-tokens.test.mjs`，登记为性能守卫 `loop-animations-composited`。光环原来的写法是其中一条反例。
- 存量例外登记在脚本的 `LOOP_ANIMATION_ALLOWLIST`，只减不增。现在只有手机端的文字扫光 `web-shimmer`。
- 新加循环动画，在 DevTools 的 Rendering 面板打开 Paint flashing：动画所在的位置一直闪绿，就是每一帧都在重画。
