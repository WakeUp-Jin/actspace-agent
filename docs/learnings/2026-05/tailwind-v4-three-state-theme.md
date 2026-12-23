# Tailwind v4 三态主题：data-theme + 一组语义 token 整体翻转

> 提炼自 `docs/histories/2026-05/20260529-2340-appearance-dark-theme.md`（外观页深色主题专项）。

## 是什么

给一个已经用 Tailwind v4 的桌面/Web 应用加「浅色 / 深色 / 跟随系统」三态主题，且**不逐组件改样式**——只覆盖一组 CSS 变量就让全站翻转。关键三件套：

1. **单一事实源是 CSS 变量**：所有颜色走语义 token `--act-color-*`，Tailwind 的 `@theme inline` 把 `--color-surface` 之类映射到 `var(--act-color-surface)`。组件只写语义类（`bg-surface` / `text-text-main` / `border-line`）。
2. **主题切换靠 `<html data-theme>`**：`:root[data-theme="dark"]` 覆盖整组 `--act-color-*`；浅色值留在 `:root` 默认块。换主题 = 换一个属性值，浏览器重算变量，全站颜色一次性翻转。
3. **「跟随系统」让 CSS 自己跟，不写 JS**：
   ```css
   :root[data-theme="system"] {
     @media (prefers-color-scheme: dark) { /* 复用深色那组覆盖 */ }
   }
   ```
   不需要 `matchMedia` 监听器去手动重应用——OS 外观变化时 media query 自动重算。

## 为什么这么做

- **逐组件加 `dark:` 类 = 维护地狱**：每个颜色要写两遍、漏一个就花脸。把颜色集中到变量层，主题逻辑只活在 `tokens.css` 一个文件里，组件零感知。
- **system 态用 JS 监听容易出 bug**：监听器忘了解绑、初始态和监听态不一致、SSR/首帧闪烁。把 system 收敛成「CSS 在 `[data-theme="system"]` 作用域内自己读 media query」，状态机更简单、无副作用。

## Tailwind v4 的关键动作：自定义 `dark:` variant

少数组件需要在深色主题额外调整阴影等细节。颜色仍通过主题 token 成对定义。Tailwind v4 默认的 `dark:` 跟 `prefers-color-scheme`，但我们的事实源是 `data-theme`，两者会打架。用 `@custom-variant` 对齐：

```css
@custom-variant dark {
  &:where([data-theme="dark"], [data-theme="dark"] *) { @slot; }
  @media (prefers-color-scheme: dark) {
    &:where([data-theme="system"], [data-theme="system"] *) { @slot; }
  }
}
```

这样 `dark:shadow-[...]` 在「显式深色」和「system 且 OS 深色」两种情况下都生效，与变量层的翻转口径完全一致。

## 原生 chrome 要单独同步（Electron）

CSS 变量管不到 Electron 的交通灯、原生滚动条、右键菜单。这些靠主进程：

```ts
// renderer，见 appearance/apply.ts
root.setAttribute("data-theme", prefs.theme);
appearanceApi.setNativeTheme(prefs.theme);
```

桌面主进程通过 `contract.appearance.setNativeTheme` 接收主题，值为 `light`、`dark` 或 `system`。窗口创建前的恢复见 [startup-theme.ts](../../../apps/desktop/src/main/startup-theme.ts)。

## 常见陷阱

- **图表颜色要传达数据含义。** 中性边线色无法区分系列，使用 `--act-chart-series-*` 或对应领域的数据色。需要浅底色时从这些 token 派生。低透明度装饰层的例外不能用来绕过数据色规范。
- **Tooltip 跟随语义色**。[图标按钮的说明](../2026-06/icon-button-tooltip-accessibility.md)和其他浮层一样使用当前主题的抬升表面、正文和边线。具体搭配见[视觉 token 规范](../../design-docs/frontend/front-视觉token规范.md)。
- 恒色按组件用途核对。例如当前 Switch 的白色滑块不能推导出所有浮层或按钮都应固定颜色。
- 首帧前恢复外观。检查窗口底色、页面和原生控件的第一帧是否一致。

## 自检问题

1. 为什么「跟随系统」用 `[data-theme="system"]` 作用域里的 media query，而不是 JS 监听 `matchMedia`？
2. 默认的 Tailwind `dark:` 和我们的 `data-theme` 体系为什么会冲突，`@custom-variant` 怎么把两者对齐？
3. 图表色、浮层色和开关滑块各来自哪里？换主题后应分别怎样变化？
