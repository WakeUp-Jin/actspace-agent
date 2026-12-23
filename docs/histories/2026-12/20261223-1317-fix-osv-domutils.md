## [2026-12-23 13:17] | Task: 把官网构建工具链里的 domutils 固定到 4.1.2（OSV 通告的 6 条）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB），Node.js 22.24.0，pnpm 10.33.0`

### 📥 User Query

> Question osv_domutils: Selected option(s) fix_separate_pr

选项的原话：「修，单独一个小 PR」。提问时说的情况：依赖漏洞扫描从 2026-12-22 晚上起在改了依赖文件的 PR 上都是红的，红的是 `domutils`，和那些 PR 自己的改动无关。

### 🛠 Changes Overview

**Scope:** 根 `package.json` 的 `pnpm.overrides`，`pnpm-lock.yaml`，技术债表

- **现象**：OSV 在 2026-12-22 公布了 `domutils` 的 6 条通告（2 条高危、4 条中危），都是处理嵌套很深或很宽的文档时拖慢、拖垮程序这一类（占满 CPU、调用栈溢出、对象成倍变多），从 4.1.0 起修复，3.x 没有修复版。锁文件里是 `domutils 3.2.2`，所以「供应链安全 / osv-scan」在每个改了 `package.json` 或锁文件的 PR 上失败，每周一的定时扫描也会失败。
- **它从哪来**：整个工作区只有一条链路，`@actspace/site → astro 7.4.7 → svgo 4.1.0 → css-select 6.0.0 → domutils`。桌面端、Web 端、Host 都不装它。
- **为什么用 overrides**：最新的 svgo（4.1.0）要求 `css-select ^6.0.0`，这条线上只有 6.0.0，它要求 `domutils ^3.2.2`。`css-select 7.0.0` 已经改用 `domutils ^4`，但 svgo 还没有跟上；最新的 astro（7.5.3）用的也还是 `svgo ^4.1.0`。升级 astro 或 svgo 都到不了修复版。做法和 2026-12-13 处理 `css-what` 时一样。
- **改动**：`pnpm.overrides` 加一行 `"domutils": "4.1.2"`。锁文件里跟着变的只有它自己带的三个依赖：`dom-serializer 2.0.0 → 3.2.0`，新增 `domhandler 6.0.1` 和 `domelementtype 3.0.0`，`entities 4.5.0` 不再有人用（`dom-serializer` 3 用的 `entities 9.0.0` 本来就在锁文件里）。css-select 自己直接用的 `domhandler 5.0.3` 没有变，其它包的版本都没有动。新进来的几个包的许可证是 BSD-2-Clause 和 MIT，都在依赖审查允许的范围里。
- 技术债表「CI 与工程化遗留」加一行：这一行 override 什么时候可以删。

### 🧠 Design Intent (Why)

- **为什么修，不给扫描加例外**：这 6 条在这个仓库里实际走不到（见下一条），加例外也说得通。但例外要逐条维护，同一个包之后再出通告容易被一起放过；换到修复版之后扫描规则不用动。
- **换的是大版本（3 → 4），实际影响有多大**：`domutils` 4 只提供 ESM，要求 Node 20.19 以上；仓库的 CI 用 Node 22，官网的两条部署路径（Netlify、GitHub Pages）用 Node 24。css-select 只在调用方没有传适配器时才用 `domutils` 的函数，而 SVGO 每次都传自己的适配器；官网的配置也没有打开 SVG 优化，只是 `astro/config` 在加载时把 SVGO 连同 `domutils` 一起引入。用 V8 覆盖率量过：官网构建和下面的比对脚本里，`domutils` 的 8 个文件都被加载，里面 56 个函数只有一个枚举的初始化在加载时跑了一次，对外的函数一个都没有被调用（改之前的 3.2.2 也是这样）。所以这次换版本要确认的只有一件事：新版本在这几个 Node 版本上加载得起来。
- **为什么是 4.1.2，不是刚好修复的 4.1.0**：4.1.2 是当前的最新版（2026-12-04 发布），它把 `dom-serializer` 的要求提到了 `^3.2.0`，带上了 `dom-serializer` 3.1.2 里的两条安全修复。
- **为什么不改成 override `css-select` 到 7.0.0**：那样也能带进 `domutils` 4，但 css-select 的函数是 SVGO 真的会调用的，换它的大版本比换一个只被加载的包风险大，跟着变的包也更多。

### 验证

- **扫描**：用和 CI 同一个版本的 osv-scanner（2.7.0，核对了发布页的 SHA-256）、同样的参数（`--allow-no-lockfiles --recursive ./`）各扫一份干净导出的目录。`main`：1 个包、6 条（2 高危、4 中危），都是 `domutils 3.2.2`，和 CI 上的失败一致。改后：「No issues found」。
- **官网产物**：改前（`domutils 3.2.2`）改后各构建一次，50 个页面、381 个文件、16,849,265 字节，逐字节相同。改后用 Node 24.24.0 再构建一次，产物也相同；按 Netlify 的设置（`SITE_BASE=/`）用 Node 24 构建通过。
- **SVGO 的输出**：官网的 10 个 SVG 加 2 份手写的、带组合、类名、属性、伪类选择器的 SVG，各用默认配置和一套带选择器插件的配置（`removeAttributesBySelector`、`removeElementsByAttr`、`prefixIds`、`convertStyleToAttrs` 等）优化，24 份输出改前改后相同。SVGO 的 ESM 入口和 CJS 入口在 Node 22.24.0、24.24.0 上都加载得起来。
- **安装**：冻结安装通过；`pnpm install --lockfile-only` 重新算一遍，锁文件不变。
- **其它检查**：官网测试（9 个文件、59 条）、官网类型检查（`astro check`，75 个文件）、根构建、`pnpm typecheck`、包边界（`check:packages`）、`pnpm lint`、`npm run ci`、`check:docs`、`check:current-docs` 通过。`pnpm test` 全量：123 个单元里 122 个通过；没过的「脚本与进程级测试」只失败一条（571 条里 563 通过、1 失败、7 跳过），是 `main` 上本来就红的桌面端装包名单那一条，和这次改动无关，由另一个 PR 修。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：Netlify 和 GitHub Pages 的真实部署环境。Node 24 的构建是本机按 Netlify 的设置跑的；改了锁文件的 PR，Netlify 会出一次预览构建，以那一次为准。GitHub Pages 那条是手动触发的备用部署，没有触发。CI 上的 osv-scan 以 PR 上的结果为准，本机用的是同一个版本的扫描器和同样的参数。
- **遗留**：这一行 override 在 svgo 换到 `css-select 7` 以上之后可以删，已登记在技术债表「CI 与工程化遗留」。

### 📁 Files Modified

- `package.json`
- `pnpm-lock.yaml`
- `docs/exec-plans/tech-debt-tracker.md`
