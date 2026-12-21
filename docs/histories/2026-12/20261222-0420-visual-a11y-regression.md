## [2026-12-22 04:20] | Task: 加截图比对和 axe 可访问性检查，进 CI

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 前端审计后续项：视觉回归和自动化可访问性检查，截图比对加 axe。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（`scripts/` 下的新脚本和基线图、开发依赖）、`scripts/`（可访问性基线、守卫数据登记、脚本单测）、`.github`（CI 新 job、Dependabot）、`docs`

**Key Actions:**

- **共用的场景模块** `apps/desktop/scripts/browser-scenes.mjs`：起 Vite 开发服务器，打开固定版本的 Chromium，把一个 mock 场景开到不再变化。7 个场景（空态、长会话的宽窗和窄窗、审批卡、轮尾交付、侧栏、设置 › 通用），浅色、深色各一遍。
- **截图比对** `test:visual`（`test-visual.mjs`、`visual-compare.mjs`）：每个场景截一张图，和 `scripts/visual-baseline/` 里的基线逐像素比，差一个像素就失败；不一样的图、基线、差异图写到 `tmp/visual/`。`--update` 换基线，`--accept <目录>` 把 CI 画的图收成基线。
- **可访问性检查** `test:a11y`（`test-a11y.mjs`、`a11y-baseline.mjs`）：在同一批场景上跑 axe-core 的默认规则集，和仓库根的 `scripts/a11y-baseline.json` 比，多一处就失败并列出是哪些元素；`--update` 改写基线。
- **基线**：14 张截图，共 1.0 MB，每张 44–110 KB。可访问性基线记了现有界面上的 90 处（同一处在几个场景、两个主题里各算一次）。
- **守卫数据**：`scripts/a11y-baseline.json` 登记进 `check-guard-data.mjs`，数变大、多出一项算放宽。
- **CI**：新 job「桌面端截图比对与可访问性」（`visual-a11y`），列进 `ci-gate`。Dependabot 不再自动升级 `playwright-core`。
- **开发依赖**：`axe-core`、`pixelmatch`、`pngjs`，以及 `@fontsource-variable/noto-sans-sc`、`@fontsource-variable/jetbrains-mono`。两套字体和 `apps/promo-video` 已有的是同一个版本，锁文件里没有多出字体包。
- **文档**：`FRONTEND_VERIFICATION.md`（新小节、验收矩阵）、`CICD.md`（job 说明、Dependabot）、前端新功能开发清单（§9、§10）、技术债两条。

### 🧠 Design Intent (Why)

现有的检查各管一段：单测管逻辑，`check:frontend-tokens` 和 `check:frontend-theme` 管写法和 token 的色值，浏览器回归管量得出来的数（位移、出界）。「改了一个公共样式，别的页面看起来变没变」没有东西管，只能靠人逐页看。可访问性只有 Biome 的静态规则，渲染出来之后的对比度、角色和属性配不配没有查过。

**逐像素，不留容差。** 颜色 token 的改动往往只差几级。pixelmatch 默认的阈值下，一块灰色整体偏 27 级都算「一样」（量过：偏 30 级才报），这类改动正好漏过去。所以阈值是 0，抗锯齿的像素也算。

**能逐像素比，靠把三样东西定死。** 浏览器用 `playwright-core` 这个版本配套的 Chromium（161.0.8219.4），不用系统的 Chrome。字体用开发依赖里带的思源黑体和 JetBrains Mono：应用不打包字体，平时用系统字体，而系统字体每台机器不一样。做法是把这两套字体登记在字体栈开头的名字上（`-apple-system`、`SFMono-Regular`、`SF Mono`），网页字体比同名的系统字体优先；再用 CDP 查每一段文字实际用的字体，有落到系统字体上的就失败。时间固定在 2026-12-01 10:00（UTC+8）。

**四个启动参数都是量出来的**（设置页浅色，每种写法各跑一遍，第二列换了一套 hinting 和次像素都不同的 fontconfig 配置）：

| 启动参数 | 正常的 fontconfig | 换过的 fontconfig |
| --- | --- | --- |
| 三个都写 | `69928f0cb4` | `69928f0cb4` |
| 去掉 `--disable-gpu` | `69928f0cb4` | `69928f0cb4` |
| 去掉 `--font-render-hinting=none` | `64dda6902f` | `832501b517` |
| 去掉 `--disable-lcd-text` | `9c751c3cf5` | `9c751c3cf5` |
| 三个都不写 | `6dfa5ed0a5` | `07e8b6092a` |

`--font-render-hinting=none` 是让结果不随系统配置变的那一个。`--disable-lcd-text` 决定画成哪一张，基线是带着它出的。`--disable-gpu` 在这台没有显卡的机器上写不写一样，留着是保险。第四个 `--disable-partial-raster` 来自另一次排查：给页面加「减少动效」时，设置页卡片圆角上有 40 个像素在两次运行之间不一样（同一配置 6 次里 4 次一种、2 次另一种）。原因是 Chromium 局部重绘时只重画变了的一小块，圆角边缘的抗锯齿和整块重画差几个像素，而哪一块先画取决于时序。加上这个参数后 10 次全是同一张。正式脚本不开「减少动效」，没有复现过这个问题，加它是防 CI 的机器快慢不同。

**基线图放在仓库里。** PR 的 Files changed 里能并排看到换掉的每一张图，不依赖外部存储。代价是体积：现在 1.0 MB，以后每次改到侧栏、标题栏、输入框这类每个场景都有的部分，14 张一起换，git 历史再多约 1 MB。所以场景数要克制。

**只收静止的场景。** 脚本靠「隔 150ms 连着两张截图一样」判断画面停下来了。量过：`thinking`、`markdown` 场景判定「停了」之后再过 4 秒画面又变了；`streaming`、`side-chat` 要 3–4.5 秒才停。流式输出中途停顿一下就会被当成停了，截到哪一帧不一定，所以不收。

**基线只认 Linux x64。** 同一个浏览器在 macOS、Windows 上画字的方式不同。在这两个平台上脚本直接退出并给出做法：推到 PR 让 CI 比，CI 把它画的图放进 artifact，用 `--accept` 收成基线。

**可访问性基线按元素数记，不按选择器记。** axe 给的选择器里有 Radix 每次运行生成的 id，换一次运行就对不上。基线是「规则 › 场景-主题 › 元素数」，数只许减。

**存量问题不在这次修。** axe 报的五类问题，修法各是一项单独的行为改动（输入框要不要做成 combobox、按钮的可访问名称、标题栏放进地标、代码高亮换色），登记在技术债里。这次只把它们记成基线，保证不再变多。

**单独一个 job。** 已有的「桌面端浏览器回归」用 runner 镜像预装的 Chrome，量位移和出界够用，也不用下载。这里要逐像素比，浏览器不能跟着镜像变，每次运行要下载约 140 MB。分开之后两边互不影响。

**Dependabot 不再自动升 `playwright-core`。** 它的版本决定用哪个 Chromium，一升级基线多半要重出。两套字体和 `axe-core` 照常自动升级：换了版本之后字形变了或多了规则，那个 PR 的这个 job 会失败，按输出处理。

### 验证

- **稳定性**：设置页浅色连拍 20 次是同一个哈希，限制成单核 10 次也是。正式脚本在下面各种条件下完整跑过的每一遍都是 14 张全过。
- **换系统字体**：这台机器有 373 个系统字体文件。把 fontconfig 换成只有 DejaVu（8 个文件）、只有 Liberation（12 个文件）各跑一遍，14 张都和基线逐像素相同。也就是说这些图里没有一个字形来自系统字体，包括占位文字和伪元素里的文字。fontconfig 里一套字体都没有时浏览器直接崩，所以机器上至少要有一套系统字体。
- **换 CPU 指令集**：基线是在带 AVX-512 的 Xeon 上出的，CI 的 runner 不一定有。用一个只在试验里用的垫片拦下浏览器进程里的 CPUID 指令（`arch_prctl` 的 `ARCH_SET_CPUID`），分别让它看不到 AVX-512、再看不到 AVX2 / FMA / BMI、再看不到 AVX，各跑一遍，14 张都和基线逐像素相同。每一遍里 19 个浏览器进程读到的都是改过的值。同一种指令集下 AMD 和 Intel 个别指令的结果不同，这一点模拟不了。
- **Vite 的依赖缓存是冷的**、**限制成单核**：结果相同，只是慢。
- **截图比对的失败路径**，都在改坏的代码上看到了失败再还原：边框色改一级（`#deded9` → `#dedfd9`），7 张浅色图失败（814–9840 个像素，占 0.08%–0.96%，颜色最多差 1–2 级），深色全过；多出一张没有场景的基线图；字体别名写错（指出落到了 WenQuanYi Micro Hei 和 Noto Sans）；缺基线；不认识的场景名或参数以 2 退出。`--accept` 把一张图收回来之后和原来的基线哈希相同。
- **可访问性检查的失败路径**：把 `--act-color-text-faint` 从 `#666660` 调浅到 `#8a8a84`，`empty-light` 的 `color-contrast` 从 0 变成 6 处，`sidebar-light` 从 0 变成 18 处（对比度 3.01），脚本失败并列出每一个元素。
- **单测**：`scripts/test/a11y-baseline.test.mjs` 8 条（比对、改写、只跑部分场景、已删除的场景、键排序），`visual-compare.test.mjs` 5 条，`guard-data-check.test.mjs` 加了可访问性基线的断言。把比对的阈值改回 pixelmatch 的默认值，`visual-compare` 有 2 条失败。
- **耗时**（4 核）：`test:visual` 33–34 秒，`test:a11y` 约 33 秒；Vite 缓存冷的时候 34 秒、36 秒；单核 59 秒、63 秒。
- **全量测试**：先 `pnpm build:deps`，再 `pnpm test:changed`（改了锁文件，范围是全量）：119 个单元通过，用时 13 分 17 秒。桌面端 364 个文件、4097 个用例：4086 个通过，4 个是守卫自己的 `it.fails`，7 个跳过。脚本与进程级测试 557 个用例：550 个通过，7 个跳过。跳过的都是 main 上原有的。三个浏览器回归脚本和 `pnpm check:startup-budget --renderer --web` 通过。
- `pnpm lint`、`pnpm --filter @actspace/desktop typecheck`、`npm run ci`、`check:frontend-tokens`、`check:frontend-theme`、`check:renderer-bridge`、`check:hot-path-reads`、`check:scale-tests`、`check:test-suite`、`check:docs`、`check:current-docs`、`test:frontend-tokens` 通过。`pnpm check:guard-data` 报一处：判断放宽的脚本改了（见下）。
- **CI 第一次运行**（PR #238）：runner 是 `ubuntu-26.04` 镜像（20261214.36.1）、Xeon Platinum 8573C；基线是在 Ubuntu 24.04 上出的。Chromium 3 秒下载完，直接能启动；14 张和基线逐像素相同，`test:a11y` 的数和基线一致。这说明换系统镜像的大版本不影响；两台机器的 CPU 是同一代 Xeon（出基线的机器 `/proc/cpuinfo` 里是 family 6、model 207，和 8573C 一样是 Emerald Rapids），所以这一次没有说明换 CPU 不影响。整个 job 2 分 33 秒：装依赖 14 秒，`pnpm build:deps` 43 秒，装 Chromium 4 秒，截图比对 42 秒，axe 41 秒。「守卫数据检查」只报了预期的那一处。
- **CI 第二次运行**落在 AMD EPYC 9V45 上（同一个镜像）：14 张仍然逐像素相同，`test:a11y` 的数一致。job 1 分 41 秒，`pnpm build:deps` 有缓存时 14 秒，截图比对 33 秒，axe 31 秒。到这里 Intel 和 AMD 各有一次数据。
- **CodeQL 在第一次运行里报了两处「文件系统竞态」**（`js/file-system-race`，高）：两个脚本都是先 `existsSync` 再读、后面又写同一个文件。改成直接读：`test-visual.mjs` 读不到（`ENOENT`）当作还没有基线，读到的内容留着写 `*.expected.png`，不读第二遍；`test-a11y.mjs` 的基线是仓库里的文件，开头就读，没有就直接报错，不等浏览器跑完。本机装 CodeQL 2.27.7、用仓库的配置复查：改之前报的是同样两处（`test-a11y.mjs:93`、`test-visual.mjs:113`），改之后 201 条规则 0 处。改完重跑：两个脚本各 14 个 PASS；拿走一张基线，报「还没有基线」；基线换成另一张图，`*.expected.png` 和当时的基线逐字节相同；拿走 `scripts/a11y-baseline.json`，0.9 秒内以 `ENOENT` 退出。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - CI 上跑到过两种 CPU（Xeon Platinum 8573C、AMD EPYC 9V45），各一次。runner 的 CPU 型号不由仓库定，别的型号没有跑到过。哪天不相同了，做法是从 artifact `visual-diff` 用 `--accept` 收基线，并查清差在哪。
  - 有显卡的机器上 `--disable-gpu` 起不起作用。
  - macOS、Windows 上只验证了脚本会退出并给出做法；`--accept` 是在 Linux 上走通的。
  - 截图里的字体不是用户机器上的那一套，中英文混排的实际观感仍要在 Electron 里看。
- **遗留**（都登记在 `docs/exec-plans/tech-debt-tracker.md`）：
  - axe 查出的存量 90 处没有修：输入框的 `aria-expanded`（致命）、九个按钮看得见的字不在可访问名称里、标题栏和侧栏分隔条不在地标里、设置页没有一级标题、代码高亮和危险色的对比度，以及新发现的侧栏「待审批」在选中行上 4.24。
  - 只有 7 个静止场景；设置的其余分区、统计页、轨迹视图、右侧面板、Space，以及所有要点开才有的状态都不在里面。
  - PR 上的「守卫数据检查」会失败一次：登记新基线要改 `scripts/check-guard-data.mjs`，而这个检查把「判断放宽的脚本改了」也算作要维护者确认的事。需要维护者给 PR 加一次「允许放宽守卫」标签。

### 📁 Files Modified

- `apps/desktop/scripts/browser-scenes.mjs`（新增）
- `apps/desktop/scripts/test-visual.mjs`（新增）
- `apps/desktop/scripts/visual-compare.mjs`（新增）
- `apps/desktop/scripts/test-a11y.mjs`（新增）
- `apps/desktop/scripts/a11y-baseline.mjs`（新增）
- `apps/desktop/scripts/visual-baseline/*.png`（新增，14 张）
- `apps/desktop/package.json`
- `pnpm-lock.yaml`
- `scripts/a11y-baseline.json`（新增）
- `scripts/check-guard-data.mjs`
- `scripts/test/a11y-baseline.test.mjs`（新增）
- `scripts/test/visual-compare.test.mjs`（新增）
- `scripts/test/guard-data-check.test.mjs`
- `.github/workflows/ci.yml`
- `.github/dependabot.yml`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/CICD.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/exec-plans/tech-debt-tracker.md`
