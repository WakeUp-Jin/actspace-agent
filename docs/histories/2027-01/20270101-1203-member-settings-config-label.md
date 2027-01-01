## [2027-01-01 12:03] | 成员设置弹窗的配置标签不折行

### 🤖 Execution Context

前端开发（DeepSeek），DeepSeek，Space 任务 T3，独立 worktree `fix/member-settings-config-label`；返工见下方「T5 返工」。

### 📥 User Query

> 成员设置弹窗的「配置」区块左列太窄，「context 文件」被拆成「context 文」和「件」两行，右侧还有空白。两个标签都保持单行，两行的值从同一位置开始，不挤压右侧内容，弹窗整体宽度不因此变宽。
>
> T5 返工：连续长文件名 / 长插件名在值列里断不了行，撑出弹窗（48 字符文件名在 1280 / 480 下溢出 8 / 28px，83 字符溢出 260 / 280px，55 字符插件名溢出 70 / 90px）。

### 🛠 Changes Overview

**T3（7a507e030）**

- `MemberSettingsDialog` 的 `ConfigSummary` 从两行 flex 改成两行共用的 grid：`grid-cols-[max-content_minmax(0,1fr)]`，列间距沿用原来的 `gap-x-1.5`、行间距 `gap-y-2`。
- 两个标签去掉写死的 `w-16`，改为 `whitespace-nowrap`；列宽按最长的「context 文件」取 max-content，两行共用这一列，值从同一列起点开始。
- 值（徽标和 context 文件名）包进 `flex min-w-0 flex-wrap items-center gap-1.5` 的单元格，在自己的列里换行，不撑宽标签列或溢出右侧。
- 新增 `apps/desktop/src/renderer/test/space-member-settings-config.test.tsx`，锁住标签不折行、不写死宽度、两行的值同列同起点、值列可换行。

**T5 返工（本次提交）**

- `MemberSettingsDialog.tsx`：值列里的每个子项都加上收缩和断词能力。
  - context 文件 `<code>`：`min-w-0 max-w-full break-all`。
  - 插件包 chip 的 `CHIP_CLASS`：`min-w-0 max-w-full break-all`；固定 `h-5` 换成 `min-h-5 py-0.5 leading-4`——单行仍是 20px 高，折行时随文字长高（16px 行高 + 上下各 2px 内边距），不裁剪也不重叠。
- 新增真实 Chromium 布局回归 `apps/desktop/scripts/test-member-settings-layout.mjs`（`pnpm --filter @actspace/desktop test:member-settings-layout`，已接入 CI 的「桌面端浏览器回归」）：在 480 / 1280 两档宽度、浅深两套主题下量普通配置、48 字符 / 83 字符长文件名、55 字符长插件名、15 枚插件包五组数据：弹窗和配置区无横向溢出、标签单行且两行值起点一致、子项不超出值列、折行的 chip 高度足够且文字在 chip 内不重叠、单行 chip 仍为 20px。
- `space-member-settings-config.test.tsx` 补一条单测，锁住这两个子项的收缩 / 断词类名和 chip 不再写死高度。
- `docs/FRONTEND_VERIFICATION.md` 补上这个回归脚本的说明。

### 🧠 Design Intent (Why)

原来的 `w-16` 是 64px，而 12px 的「context 文件」实测需要 70px，所以标签在固定宽度里自己折行；右侧其实还有大量空间。用 `max-content` 的标签列按内容取宽，既不用写死更宽的固定值，也不改变弹窗的 `md` 宽度（460px），两行仍然值对齐。名册详情 `AgentDetailView` 用的是 88px 固定列的 grid，浏览器实测两个标签都是单行（标签宽 88px，值从同一起点开始），没有同样的问题，因此未改。

T5 的回归来自：`minmax(0,1fr)` 和 `min-w-0` 只让值列本身能收缩，`flex-wrap` 只在多个子项之间换行；flex 子项默认 `min-width: auto` 会卡在自身 min-content 宽度上，一个没有断点的长字符串既缩不进值列也没有换行机会。给每个子项加 `min-w-0`（可以比 min-content 更窄）和 `break-all`（任意位置可断词），长名字就会在值列宽度内折行。chip 原来是固定 `h-5`，文字折成两行会溢出盒子，所以改成 `min-h-5 py-0.5 leading-4`：单行 16 + 4 = 20px，和原来的 `h-5` 等高；两行 36px，行高与上下内边距正常。

### 验证

T5 返工后的真实浏览器量测（`?mock=space&pushes=off`，拦截 `space-store.ts` 的 mock 配置，打开「后端 Agent 的设置」弹窗；截图和完整 `metrics-after.json` 在 worktree 之外的 `t5-rework/` 目录）：

| 数据 | 窗口 | 基线 e5308c0c2 | 7a507e030 | 返工后 |
|---|---:|---:|---:|---:|
| 48 字符连续英文文件名 | 1280 | 0 | 8 | 0 |
| 同上 | 480 | 0 | 28 | 0 |
| 83 字符连续英文文件名 | 1280 | 185 | 260 | 0 |
| 同上 | 480 | 205 | 280 | 0 |
| 55 字符连续英文插件名 | 1280 | 未测 | 70 | 0 |
| 同上 | 480 | 未测 | 90 | 0 |

返工后弹窗宽度仍是 460 / 440px，两个标签各 1 行（高 17.39px），值起点 517.73 / 127.73 两行一致。48 字符文件名折成 2 行（1280、480），83 字符折成 2 / 3 行，55 字符插件名在 chip 内折成 2 行、chip 高 36px、文字都在 chip 内；普通单行 chip 仍高 20px，15 枚插件包仍分成多行且无溢出。

浏览器回归 `test:member-settings-layout` 在返工前（7a507e030）失败于 48 字符 / 480：弹窗 `scrollWidth 466 ≠ clientWidth 438`；返工后 480 / 1280、浅 / 深两套主题共 20 组用例全部通过。

另外量了名册详情 `AgentDetailView`（按要求未改）：同样长名字下它的值列内部也会溢出（83 字符文件名在 1280 / 480 下值列分别溢出 48 / 328px，55 字符插件名在 480 下溢出 133px，48 字符文件名在 480 下溢出 75px），属于既有问题。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在浏览器 renderer mock 里量测了 1280、480 和浅深主题，未在 Electron 窗口里目视验收；截图比对与 axe 检查的场景不包含这个弹窗，未运行 `test:visual` / `test:a11y`。新增的浏览器回归脚本只在本机 macOS Chrome 上跑过，未在 CI 的 Linux Chrome 上实际跑过。
- **遗留**：`AgentDetailView` 的配置摘要在连续长文件名 / 长插件名下同样会溢出（既有问题，本次不动），需要时另开任务处理。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/dialogs/MemberSettingsDialog.tsx`
- `apps/desktop/src/renderer/test/space-member-settings-config.test.tsx`
- `apps/desktop/scripts/test-member-settings-layout.mjs`（T5 新增）
- `apps/desktop/package.json`（T5：`test:member-settings-layout`）
- `.github/workflows/ci.yml`（T5：浏览器回归加一步）
- `docs/FRONTEND_VERIFICATION.md`（T5：补回归脚本说明）
