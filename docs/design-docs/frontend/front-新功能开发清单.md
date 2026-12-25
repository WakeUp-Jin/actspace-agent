# 前端新功能开发清单

新增或改动 Desktop renderer 功能前先读这一页。每条规则只写一句，细节以链接的规范为准；「检查」列写哪个命令会拦住违反这条规则的代码，写「评审」的没有自动检查。读完这页，再读 [视觉 token](front-视觉token规范.md)、[文案与状态表达](front-文案与状态表达规范.md)、[组件与交互模式](front-组件与交互模式规范.md) 三份，最后按 [README](README.md) 的路由表读对应区域规范。

路径缩写：`R/` = `apps/desktop/src/renderer/`，`M/` = `apps/desktop/src/main/`。

## 1. UI 自检（交付前逐条对，任何一条答不上来就先改）

1. 去掉所有彩色，页面层级还看得懂吗？运行、开启和 Chat 模式用色符合语义吗？发送按钮是否区分三种模式？——[视觉 token §1](front-视觉token规范.md#1-颜色职责)
2. 浅色、深色、480px 窄窗都看过吗？——[视觉 token §3](front-视觉token规范.md#3-主题机制与硬约束)
3. 字号全是 `text-act-*`，除轨迹视图和统计页外没有小于 11px 的字吗？——[视觉 token §5](front-视觉token规范.md#5-字体与字号)
4. 每一行灰色说明小字，删掉后用户会选错、误花钱或误以为安全吗？不会就删。——[文案规范 §2](front-文案与状态表达规范.md#2-说明文字默认不写)
5. 同一信息在这个区域只出现一次吗？有文字的地方没再加图标，组内一致的标记放在了组标题吗？——[文案规范 §3](front-文案与状态表达规范.md#3-同一信息只出现一次)
6. 状态是「文字或图标其一加颜色」，不是只靠颜色、也没叠加吗？——[文案规范 §4](front-文案与状态表达规范.md#4-状态表达)
7. 空 / 零 / 未知 / 加载 / 失败都按固定写法吗？有没有伪造数据、占位入口？——[文案规范 §5–6](front-文案与状态表达规范.md#5-空值零值未知错误加载)
8. 按钮、弹层、Tooltip 都用 `ui/` 原语，variant 与尺寸选对，纯图标按钮有 `label` 吗？——[组件规范 §2–4](front-组件与交互模式规范.md#2-button-与-iconbutton)
9. 能撤销的操作给了撤销条，只有不可恢复或提升权限的才弹确认框吗？——[组件规范 §5](front-组件与交互模式规范.md#5-确认与撤销)
10. 行与表格：从属行没缩进、表头与首列对齐、标签 `shrink-0 whitespace-nowrap`、值 `min-w-0 truncate`、完整值在 `title` 吗？——[组件规范 §6–7](front-组件与交互模式规范.md#6-设置页的行分组与对齐)
11. 新界面或改版前，找过 1–2 个同类产品截图并把取舍写进区域规范了吗？——[组件规范 §9](front-组件与交互模式规范.md#9-对标与-demo)

## 2. 样式与 token

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 字号、圆角、阴影、层级、动效时长只用 token（`text-act-*`、`rounded-act-*`、`shadow-act-*`、`z-(--act-z-*)`、`duration-(--motion-*)`），不写死数值 | [视觉 token](front-视觉token规范.md) §5、§7–§10 | `pnpm check:frontend-tokens` |
| 循环动画只动 `transform` / `opacity`，不动渐变角度、背景、阴影、宽高、自定义属性 | [动画规范](front-动画规范.md) §2–§3 | `pnpm check:frontend-tokens`；用 JS 驱动的靠评审 |
| 颜色只用随主题翻转的语义类或变量，不写 `text-black`、`bg-white`、`#hex`、`rgba()`、Tailwind 调色板色 | [视觉 token](front-视觉token规范.md) §3 | `pnpm check:frontend-theme` |
| 要读的字用 `text-main` / `text-muted` / `text-faint`，输入框占位符用 `text-faint`；`text-subtle` 只给箭头、分隔点这类装饰。改文字色或底色的色值后，四档文字色在八种底色上仍要过对比度门槛 | [视觉 token](front-视觉token规范.md) §1 第 5 条、§2 | `pnpm check:frontend-theme`（对比度门槛、占位符）；一处文字算不算装饰靠评审 |
| 间距走 4px 网格的 Tailwind 刻度，不写 `p-[7px]`、`gap-[3px]` 这类任意值；改到有存量的文件顺手收到相邻刻度 | [视觉 token](front-视觉token规范.md) §6 | `pnpm check:frontend-tokens`（间距任意值数只许减） |
| 图标只用 lucide 规范名（不用 `Loader2`、`Trash2`、`AlertTriangle` 这类别名），同一含义只用一个图标，`size` 用档位，业务组件不传 `strokeWidth` | [视觉 token](front-视觉token规范.md) §12 | `pnpm check:frontend-tokens`（命名与线宽）；尺寸靠评审 |
| 普通 UI 样式写在组件的 Tailwind utility 里，不往全局 CSS 加；新增全局样式先确认归属和 cascade layer | [视觉 token](front-视觉token规范.md) §11 | 评审 |
| 拼类名用 `R/components/ui/cn` 的 `cn(...)`，条件写成 `cond && "…"`；`className` 上不写模板字符串 | [视觉 token](front-视觉token规范.md) §11 | `pnpm check:frontend-tokens` |

## 3. 组件与弹层

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 看起来是按钮的，用 `R/components/ui/Button` / `IconButton`；保留原生 `<button>` 的要写 `type="button"` 并有可见 focus | [组件规范](front-组件与交互模式规范.md) §2 | `pnpm check:frontend-tokens`（原生按钮数只许减） |
| 对话框、确认框、菜单、右键菜单、下拉、浮层、悬停卡片只用 `R/components/ui/` 的原语；业务组件不写 `createPortal`、`role="dialog"`，也不为关弹层自己监听 Escape 或 document 点击 | [组件规范](front-组件与交互模式规范.md) §4 | `pnpm check:frontend-tokens` |
| 只有图标的按钮必须有可读名称和 Tooltip | [组件规范](front-组件与交互模式规范.md) §3 | 评审 |
| 悬停时才显示或隐藏的东西，键盘焦点进到这一行时也要一样：`group-hover…:opacity-100` 这类显隐在同一个类名字符串里配上 `group-has-[:focus-visible]…:` 等聚焦变体 | [组件规范](front-组件与交互模式规范.md) §8 | `pnpm check:frontend-tokens` |
| 开关用 `R/components/ui/Switch`，复选框用 `R/components/ui/Checkbox`：一拨就生效的设置用开关，要点「提交」「保存」才生效的选项用复选框；业务组件不写 `<input type="checkbox">` 和 `role="switch"` | [组件规范](front-组件与交互模式规范.md) §11 | `pnpm check:frontend-tokens` |
| 新增一块能独立坏掉的界面（面板、整页、列表、单条内容）时，外面包 `R/components/ui/ErrorBoundary`，渲染抛错只换掉这一块 | [组件规范](front-组件与交互模式规范.md) §1 | 评审；现有各处（组件规范 §1 的表）由 `R/test/error-boundary.test.tsx` 覆盖 |
| 一件事做完了、有东西在等用户答复，要让读屏软件知道时，调 `R/components/ui/LiveAnnouncer` 的 `useAnnounce()` 念一句；会一直变的容器（流式内容、列表、计时）不加 `aria-live` | [组件规范](front-组件与交互模式规范.md) §1 | 评审 |

## 4. 文件放在哪、什么时候拆

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 按区域放在 `R/components/<区域>/` 下（`settings/sections/`、`sidebar/`、`conversation/`、`workbench/`、`composer/` 等），不新建 `features/` | 本页 | 评审 |
| 区域入口文件只做布局和装配，目标 400 行以内；**任何单个文件超过 500 行就要拆**，纯函数拆成 `.ts` 并写单测，有状态的逻辑拆成 `use-*.ts`。超标文件见[技术债](../../exec-plans/tech-debt-tracker.md) | 本页 | 评审（不做自动检查） |
| 拆出的模块不反向 import 区域入口；区域内共用的样式常量放该区域的 `styles.ts` | 本页 | 评审 |
| 首屏只带首屏用得到的代码：只在个别界面用的大依赖（编辑器、图表、公式）经 `React.lazy` 或动态 `import()` 加载；加依赖前看它有没有被装成两个版本 | [什么会让代码留在生产包](../../learnings/2026-10/20261006-dev-only-code-out-of-bundle.md) | `pnpm check:startup-budget`（随 `pnpm test` 跑；desktop 和 web 的首屏 JS、CSS 超过登记的上限，该懒加载的页面进了首屏，或登记过的库被打进两份，就失败） |
| 渲染端用的第三方包加在 `apps/desktop` 的 `devDependencies`（`pnpm --filter @actspace/desktop add -D <包>`）：它们由 Vite 打进 `dist`，写进 `dependencies` 会被整包装进安装包。主进程或 preload 要引用的包才写 `dependencies` | [CI/CD](../../CICD.md)「仓库基础检查」 | `npm run ci`（`scripts/check-desktop-runtime.mjs`，两个方向都查） |

## 5. 状态放在哪

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 会话数据分三类，各只有一个归属：已持久化的走 `ClientSessionStore` 的 cell，正在运行的走 `LiveRunStore` / `TaskQueueStore`，只在本机的按会话状态（草稿、队列展示等）走 `SessionLocalStore`。组件从 store 或 Context 读，不另存副本 | [会话状态与数据流规范](front-会话状态与数据流规范.md) §2–§6 | 评审 |
| 不引入状态库；新 store 是带 `subscribe` 的小对象，React 侧用 `useSyncExternalStore` | 同上 §1 | 评审 |
| 当前会话、会话动作、输入框、运行目标从 Context 读（`useActiveSession`、`useSessionActions`、`useComposerContext`、`RunTargetContext`），不逐层传 prop | 同上 §8 | 评审 |
| 本机 / 远端的差异只通过 `RunTarget` 和 `capabilitiesOf` 的能力表判断，组件不判断 `hostId` 或 `host:` 前缀 | [工作区、Git 与运行目标](front-workspace-git-worktree-context.md)「运行目标（本机与远端）」 | 评审 |
| 读写失败要让用户看到；确实只需打控制台的，在代码注释里写明理由 | [会话状态与数据流规范](front-会话状态与数据流规范.md) §11 | 评审 |
| 流式、每帧、每个实时事件经过的代码，工作量和已输出的长度、会话长度无关：已定稿的块 memo 住，渲染函数里不建解析器等重对象，实时事件只更新受影响的部分；IPC 轮询不低于 1 秒、没变化不重算 | [性能与内存约定](../../coding-standards/perf-memory-conventions.md) §6、§7 | 评审；渲染次数用计数测试锁住（参考 `chat-markdown-render-count.test.tsx`） |
| 会话区里的消息组件挂载时不读布局（`scrollHeight`、`getBoundingClientRect()` 等）：每一轮是 `content-visibility: auto`，读一次就把那一轮整个排一遍。要尺寸用 `ResizeObserver`。消息行根元素上的 `animation` 只用来做入场 | 同上 §7；[中间消息区规范](front-中间消息区规范.md)「入场动画」 | 评审；`turn-entry-animation.test.tsx` 的 `mounting a finished turn reads no layout` 数一轮（提问加回复）挂载时的读取次数，新的消息类型要加进这条用例才管得到 |
| 主会话区只挂载已加载轮次的末尾一段，更早的轮不在 DOM 里；切换会话后的头几帧，末尾一段也还没挂齐。要滚到、量某一轮之前，先经 `useConversationScroll` 的 `navigateToTurn`、`revealMessage` 把它挂上 | [轮尾与导航规范](front-轮尾与导航规范.md)「只挂载末尾一段」 | 评审；`conversation-view-mounted-turns.test.tsx` 锁住挂载的轮数 |
| 入场动画（`rise-in`、`fade-in`、流式回复里新块的淡入）的 fill mode 写 `backwards`，不写 `both` / `forwards`：留在元素上的话，它一直单独占一个合成层、里面的字是另一种抗锯齿，带位移的还会让往上翻历史时正在看的内容被推走 | [中间消息区规范](front-中间消息区规范.md)「入场动画」 | `pnpm check:frontend-tokens`；`test:conversation-scroll` |

## 6. 怎么调用 main

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 组件、hook、store 只 import `R/api/<域>`，不碰 `window.actspace`，也不直接用 `getBridge()` | [Preload bridge 与 Mock 规范](front-preload-bridge与mock规范.md) §3 | `pnpm check:renderer-bridge` |
| 新增 IPC 能力按 7 步走：channel 常量 → 契约成员 → main 注册 → guard → mock → 调用方 → 检查；preload 里不写业务逻辑 | 同上 §4 | `pnpm check:ipc-channels` |
| 入参涉及路径、文件、设置写入或远端 Host 的，加 guard，并补一个合法、一个非法输入的用例 | 同上 §5 | 评审 + `M/test/ipc-guards.test.ts` |
| 不写 bridge 存在检查和「当前环境不支持」的降级分支 | 同上 §3 | 评审 |

## 7. 安全边界

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 工作区文件、Review 和 Git 请求经 Host 校验路径和能力，renderer 不自行拼路径授权 | [工作区访问入口](../../SECURITY.md) | 评审 |
| 打开外部链接一律经 `M/platform-actions.ts` 的 `openExternalSafely`（只放行 `https:`、`http:`、`mailto:`）；不新开窗口，不让主窗口导航到外部页面 | [SECURITY](../../SECURITY.md)「外部打开白名单」「导航防护」 | 评审 |
| 新注册的 IPC 走 `createIpcRegistrar`，自动做 sender 校验 | [SECURITY](../../SECURITY.md)「IPC sender 校验 fail-closed」 | `pnpm check:ipc-channels` |
| 已保存的 Key 不回传 Renderer，只读 `hasApiKey`、连接状态和脱敏错误。用户在表单新输入的值仅用于本次设置 | [SECURITY](../../SECURITY.md)「密钥与环境变量管理」 | 评审 |
| `console.error` 的内容会写进 `desktop-v2.log`：不把密钥、令牌、整段用户内容打进去。要留堆栈就打 `error.stack`，错误对象在日志里只剩一行消息 | [SECURITY](../../SECURITY.md)「页面报错进日志」 | 评审 |

## 8. 测试与 mock

| 规则 | 详见 | 检查 |
| --- | --- | --- |
| 用例里用 `setupBridge` / `overrideBridge` 换 bridge，不给 `window.actspace` 赋值 | [Preload bridge 与 Mock 规范](front-preload-bridge与mock规范.md) §8 | 评审 |
| 用例里没预期到的 `console.error`（包括 React 的「not wrapped in act」）会让用例失败：预期内的报错接住并断言，act 警告按对照表改用例 | 同上 §8 | `pnpm --filter @actspace/desktop test` |
| 新增 IPC 时在 `R/mock/handlers.ts` 补默认实现，或明确不补；新增 mock 场景要同步更新验证文档的场景表 | 同上 §4、§7 | 评审 |
| 拆出的纯函数和 `use-*` hook 要有单测 | 本页第 4 节 | 评审 |
| 不渲染组件的用例写在 `.test.ts` 里：它默认跑在 node 里，不起 jsdom。要用 DOM（`renderHook`、`document`、`localStorage`）或 mock bridge 的 `.test.ts`，在文件第一行写 `// @vitest-environment jsdom` | [Preload bridge 与 Mock 规范](front-preload-bridge与mock规范.md) §8 | `pnpm --filter @actspace/desktop test`（缺这一行时报 `document is not defined`、`window is not defined` 这一类错） |
| 要 DOM 的用例跑在 vm 池里，一个进程接着跑多个文件：`structuredClone` 的结果、Node 内置模块给的对象和用例里的不是同一份 `Error` / `Array`，比内容用 `toEqual`；改了 `process.env`、给 Node 内置模块打了桩，用例结束时还原 | 同上 §8 | `pnpm --filter @actspace/desktop test`（`toStrictEqual`、`toBeInstanceOf` 对不上；没还原的要到别的文件里才暴露，加 `--pool=forks` 对照） |
| 按名字查按钮（`getByRole(…, { name })`）时，名字由相邻的几个元素拼成的，元素之间写 `\s*`，不写死空格：有没有空格由布局决定，用例里算不准 | 同上 §8「按名字查元素」 | `pnpm --filter @actspace/desktop test`（写死空格的断言找不到元素） |
| `apps/web` 同样受 `check:frontend-tokens` 和 `check:frontend-theme` 约束，原生 `<button>`、`createPortal`、`role="dialog"` 只允许写在 `apps/web/src/ui/` | [Web / PWA 客户端规范](front-web-pwa客户端规范.md) | `pnpm check:frontend-tokens` |

## 9. 验收

| 规则 | 详见 |
| --- | --- |
| 按改动选验收路径：工程验证 → 浏览器 mock（`?mock=<场景>`）→ Electron；最终说明里写清实际跑过哪些 | [前端验证约定](../../FRONTEND_VERIFICATION.md) |
| 有界面变化的，看浅色、深色和 480px 窄窗；键盘走一遍：弹层的 Esc 只关最上层，关闭后焦点回到触发器 | [组件规范](front-组件与交互模式规范.md) §4、§8 |
| 改了界面的样子，截图比对会失败：看过差异图、确认每一处变化都是想要的，再 `test:visual --update` 换基线，和代码一起提交。本机不是 Linux x64 时由 CI 比，基线从 CI 的 artifact 收 | [前端验证约定](../../FRONTEND_VERIFICATION.md)「截图比对与可访问性检查」 |
| 新界面、新控件要过 axe：报出来的修掉，不往 `scripts/a11y-baseline.json` 里加数（那是存量，只许减） | 同上 |

## 10. 提交前要跑的命令

在仓库根运行：

```bash
pnpm --filter @actspace/desktop typecheck
pnpm --filter @actspace/desktop test
pnpm check:frontend-tokens
pnpm check:frontend-theme
pnpm check:renderer-bridge
pnpm check:ipc-channels   # 改了 IPC、契约或 preload 时
pnpm check:current-docs   # 改了 docs/ 时
pnpm build:deps && pnpm check:startup-budget --renderer --web   # 加了依赖、动了懒加载边界或包的根入口时
pnpm --filter @actspace/desktop test:visual   # 改了界面的样子时；只认 Linux x64，别的平台看 CI
pnpm --filter @actspace/desktop test:a11y     # 加了界面或控件时
```

`pnpm test` 已包含 `check:renderer-bridge`、`check:ipc-channels`、启动预算（`scripts/test/startup-budget.test.mjs`）和几个检查脚本自己的测试；`check:frontend-tokens`、`check:frontend-theme` 由 CI 的仓库卫生检查运行。`test:visual`、`test:a11y` 不在 `pnpm test` 里，由 CI 的「桌面端截图比对与可访问性」运行；本地第一次跑之前要 `pnpm build:deps`，并装固定版本的 Chromium（命令见[前端验证约定](../../FRONTEND_VERIFICATION.md)）。
