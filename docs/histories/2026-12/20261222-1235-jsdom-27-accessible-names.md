## [2026-12-22 12:35] | Task: jsdom 26.1 升到 27.4，消掉 osv-scan 报的 parse5 漏洞

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> User questions responses: Question merge_mode: Selected option(s) combine Question next_items: Selected option(s) jsdom, vitest5

`jsdom` 这一项在提问里的原话是「把 jsdom 升到 27.4，消掉 osv-scan 的红，改 7 条用例」。

### 🛠 Changes Overview

**Scope:** `apps/desktop`、`apps/web` 的开发依赖，桌面端 6 个测试文件，前端测试约定

**Key Actions:**

- **依赖**：`apps/desktop/package.json`、`apps/web/package.json` 的 `jsdom` 从 `^26.1.0` 改成 `^27.4.0`，锁文件跟着变。`parse5@7.3.0` 不在锁文件里了，只剩 `parse5@8.1.1`。锁文件里多了 23 个包、少了 22 个（总数 1110 → 1111），都是 jsdom 带进来的（`cssstyle` 4.6.0 → 5.3.7，`rrweb-cssom`、`nwsapi` 换成 `@acemir/cssom`、`@asamuzakjp/dom-selector` 等）。
- **7 处断言**（6 个文件）：按名字查按钮时，名字里元素和元素之间的空格从写死改成 `\s*`。各段文字和先后顺序照样查。

  | 文件 | 改前 | 改后 |
  | --- | --- | --- |
  | `context-entry-list-rules.test.tsx` | `/\/repo\/ CLAUDE\.md/` | `/\/repo\/\s*CLAUDE\.md/` |
  | `context-panel.test.tsx` | `/^工具调用 \d+$/` | `/^工具调用\s*\d+$/` |
  | `context-popup.test.tsx` | `"工具 ≈60 60%"` | `/^工具\s*≈60\s*60%$/` |
  | `harness-stats-page.test.tsx` | `/^\d+ bash /` | `/^\d+\s*bash/` |
  | `sidebar-agent-rows.test.tsx` | `"构建检查 EV · 离线"` | `/^构建检查\s*EV · 离线$/` |
  | `tool-stream-typography.test.tsx` | `"Ran pwd"` | `/^Ran\s*pwd$/` |
  | 同上 | `/Denied wc -l file/` | `/Denied\s*wc -l file/` |

- **文档**：`front-preload-bridge与mock规范.md` §8 加一小节「按名字查元素：名字由相邻的几个元素拼成时」，`front-新功能开发清单.md` 第 8 节加一行。技术债「测试 / 渲染端耗时」一行补上升级之后的用时和下一步。

产品代码没有改。

### 🧠 Design Intent (Why)

**为什么升**：CI 的 `osv-scan` 报 `parse5@7.3.0` 的 GHSA-wp8c-jm64-5g84（影响 `>=7.0.0 <8.1.1`）。OSV 在 2026-12-21 19:45（UTC）更新了这条公告，之后改到依赖文件的 PR 都会红。这个包只被 `jsdom@26.1.0` 带进来，只在测试里用，不进安装包。parse5 没有 7.x 的修复版。

**为什么是 27.4**：只跨一个大版本，而且在现在的 Vitest 4.1.12 上，更新的几版没有一版更合适。jsdom 从 27.0.1 起依赖 parse5 `^8.0.0`（27.0.0 还是 `^7.3.0`），解析到锁文件里已有的 8.1.1；27.4.0 是 27 这条线上最新的一版，对 Node 的要求是 `^20.19.0 || ^22.12.0 || >=24`。

更新的几版各在 main（`41a683476`）的代码上跑过桌面端全量，只改 jsdom 的版本，测试不改（4 核机器；26.1.0 穿插着跑了三遍，是 196、198、201 秒）：

| jsdom | 桌面端一遍 | 失败的用例 | 结论 |
| --- | --- | --- | --- |
| 27.4.0 | 225、228 秒 | 上面那 7 条 | 采用 |
| 28.1.0 | 275、279 秒 | 同样 7 条 | 比 27.4 还慢 50 秒 |
| 29.1.1 | 222 秒（一遍） | 同样 7 条 | 用时和 27.4 一样。CSSOM 整个换了实现，多跨两个大版本没有换来什么 |
| 31.3.0 | 192 秒（一遍） | 10 条，另有 2 个没接住的错误 | 最快，但和 Vitest 4.1.12 对不上，见下 |

31.3.0 多出来的问题：

- **`URL.createObjectURL` 抛错**。Vitest 4.1.12 的 jsdom 环境给它垫了一层，里面读 jsdom `Blob` 的内部字段（`_buffer`），31 里这个字段没有了。拖入图片附件的用例（`composer.test.tsx`）因此失败，并留下一个没接住的 `TypeError`。这一条在我们这边改不了。
- **`setPointerCapture` 抛 `NotFoundError`**。31.1 起 jsdom 实现了它，用例里合成的指针事件没有对应的活动指针（`trajectory-relations.test.tsx` 留下一个没接住的错误）。
- **`minmax(0, 1fr)` 序列化成 `minmax(0px, 1fr)`**，`split-view-expanded.test.tsx` 的两条断言对不上。
- Node 要 `^22.22.2 || ^24.15.0 || >=26`（30.0 起）。

Dependabot 升到 31.3.0 的 PR（#125）因此现在合不了。升级 Vitest 5 之后再试一遍，登记在技术债「测试 / 渲染端耗时」一行里。

**7 条用例为什么失败**：

- `getByRole("button", { name })` 比的是可访问名称，Testing Library 用 `dom-accessibility-api` 算。按钮里的文字分在几个子元素里时，它看子元素的 `getComputedStyle(…).display`：不是 `inline` 就在这一段前后各加一个空格。
- 用例不加载样式表。jsdom 26.1.0 对 `span`、`b`、`code`、`a` 这些没有默认块级样式的元素，`display` 返回空字符串，空字符串不等于 `inline`，所以相邻的元素之间一律有空格。jsdom 27.4.0 返回 `inline`，一律没有。用 `/tmp` 里的脚本在两个版本上逐个元素比过；jsdom 27.0.0 的发布说明里有两条对得上：默认样式表改成按 HTML 标准生成，修了 `display` 的解析。
- 两种都不是产品里真实的名字。真实的名字由布局决定。下表左边是在 Chrome 157 里打开 mock 场景量的，右边是用例里 jsdom 27 算出来的（两边的数据不是同一份，看的是有没有空格）：

  | 哪个按钮 | 布局（Chrome 里量的） | Chrome 里的名字 | 用例里 jsdom 27 算出来的 |
  | --- | --- | --- | --- |
  | Bash 行的展开按钮 | 按钮是 flex，各段是它的子项 | `Ran pnpm test`（`?mock=background-tasks`） | `Ranpwd` |
  | 侧栏远端会话行 | 按钮是 flex | `GPU：训练日志 GPU 服务器 · 离线`（`?mock=remote-host`） | `构建检查EV · 离线` |
  | Harness 统计「占用 vs 使用」的行 | 按钮是 grid | `15 bash shell ≈1.3k token / 每调用一次 每次请求带着 …`（`?mock=harness-stats`） | `15bashshell≈1.3ktoken / 每调用一次每次请求带着 …` |
  | 上下文浮层的分类行 | 按钮是 grid | `工具 ≈0 0%`（`?mock=long-session`） | `工具≈6060%` |
  | 上下文面板里规则的路径行 | 路径的两段在一个 flex 的 `span` 里 | `/repo/ CLAUDE.md`（mock 场景里没有带路径的规则，用同样结构的最小页面量的） | `…/repo/CLAUDE.md…` |
  | 上下文面板的筛选按钮 | 文字后面跟一个行内的 `<b>` | `工具调用8`（`?mock=long-session`） | `工具调用8` |

- 前五种是 jsdom 27 对不上，最后一种是 jsdom 26 对不上：原来的断言 `/^工具调用 \d+$/` 写的是一个产品里不存在的名字，一直是过的。

**为什么写 `\s*`，不写别的**：

- **不把连在一起的名字写死**（`"Ranpwd"`）。那是 jsdom 27 的算法加上「不加载样式」凑出来的，读用例的人会以为产品里就叫这个名字。
- **不在测试的 setup 里垫一层、让 `display` 回到 jsdom 26 的样子**。那样用例又都能过，但筛选按钮那一类对不上的会继续藏着。
- **不为了让用例能写死空格去改产品**（在 flex 子项之间加空白文本节点）。量过：flex 容器里只有空白的文本节点不渲染，按钮宽度不变，技术上可行；但浏览器里这些名字本来就是对的，改产品只是为了迁就测试环境。路径那一行更不该加：路径中间没有空格。
- 元素之间的空格在 jsdom 里本来就查不了：升级之前它一律有，升级之后一律没有，都和布局无关。所以 `\s*` 没有少查什么真实的东西。

**否定断言有没有变成空话**：按名字查不到才算过的断言（`queryByRole(…, { name })`），如果名字是几段拼的、又写死了空格，升级之后会因为「名字对不上」永远查不到。渲染端和 Web 端这样的查询里名字带空格的有 66 处：37 处在测试里有对着同一个名字的肯定断言（升级后照样通过）；其余 29 处逐个查了名字的来源，都是一个字符串或 `aria-label`（其中几处查的是产品里已经没有的旧名字）。没有受影响的。

### 验证

- `apps/web`：40 个文件 204 条全过。
- `apps/desktop`：367 个文件通过、2 个跳过；4160 条里 4149 条通过，4 条是守卫自己的 `it.fails`，7 条跳过。跳过的都是 main 上原有的。
- 改过的 6 个文件单独跑：53 条全过。
- 整份锁文件（1111 个包）拿去查 OSV 的接口：没有一个包有公告。同一个脚本查 `parse5@7.3.0` 会返回 GHSA-wp8c-jm64-5g84，说明查法是有效的。CI 的 `osv-scan` 要推送之后才看得到结果。
- **用时：桌面端测试一遍慢了约 28 秒（14%）**，从 196–201 秒变成 225–228 秒。量法：两个工作树都是 main（`41a683476`），一个 jsdom 26.1.0，一个只把 jsdom 改成 27.4.0，交替各跑两遍（198.41、196.12 对 227.67、225.25 秒），之后 26.1.0 又跑了一遍（200.92 秒）。Vitest 报的各阶段里只有两项变了（4 个 worker 累计）：跑用例 258–266 → 332–337 秒，起环境 79–81 → 99 秒；转译、setup、加载模块没有变。两项各自的原因用单独的脚本量过：
  - `getComputedStyle` 慢了一倍。一个 2106 个元素的文档逐个元素读 `display`，26.1.0 约 123 毫秒，27.4.0 约 258 毫秒。Testing Library 按角色查元素、算名字时，对经过的每个元素都调它。
  - 每个要 DOM 的测试文件起环境多约 0.14 秒：加载 jsdom 这个库从 0.23–0.25 秒变成 0.31–0.33 秒，第一次建文档并读一次样式从 0.07 秒变成 0.13 秒。这样的文件约 240 个。
  - Web 端（40 个文件）同样交替各跑两遍：12.23、11.92 秒变成 13.87、14.06 秒，多约 2 秒。
  - CI 上桌面端分三片跑，不在最长的那条路上（#235 的一次运行里每片 130–151 秒，最长的 job 是 572 秒），所以 CI 的总用时不会变；每片实际多了多少要看推送之后的运行。
- 几种结构在 Chrome 和 jsdom 27 里各算出什么名字，用最小页面和一条临时用例各量了一遍（flex、inline-flex、grid 的子项，同一行的行内元素，文字后跟行内元素，元素之间有真实空格，inline-block，块级子元素），写进了规范的那张表。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 真实的名字只在 Linux 的 Chrome 157 里、用 mock 场景量过，没有在 Electron 里量，也没有用读屏软件听。
  - 29.1.1、31.3.0 的用时各只跑了一遍；28.1.0 为什么比 27.4 还慢没有查。
  - 31.3.0 多出来的三条失败只读了报错，没有动手改过；改完之后还有没有别的问题不知道。
- **遗留**：
  - 测试慢了约 14%（见「验证」）。jsdom 31.3 上桌面端一遍是 192 秒，比升级前还快一点，但要等 Vitest 升级之后才能用。登记在技术债「测试 / 渲染端耗时」一行里。
  - 上下文面板的筛选按钮在浏览器里的名字是「工具调用8」「用户3」这样连着的（文字和计数是同一行里相邻的行内元素，中间靠外边距隔开）。读屏软件念出来和有空格时差别不大，没有改。来源筛选的按钮（`ContextEntryList.tsx`）和 `ui/UnderlineTabs.tsx` 带计数的标签是同样的写法，没有量。没有登记技术债。

### 📁 Files Modified

- `apps/desktop/package.json`
- `apps/web/package.json`
- `pnpm-lock.yaml`
- `apps/desktop/src/renderer/test/context-entry-list-rules.test.tsx`
- `apps/desktop/src/renderer/test/context-panel.test.tsx`
- `apps/desktop/src/renderer/test/context-popup.test.tsx`
- `apps/desktop/src/renderer/test/harness-stats-page.test.tsx`
- `apps/desktop/src/renderer/test/sidebar-agent-rows.test.tsx`
- `apps/desktop/src/renderer/test/tool-stream-typography.test.tsx`
- `docs/design-docs/frontend/front-preload-bridge与mock规范.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261222-1235-jsdom-27-accessible-names.md`
