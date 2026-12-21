## [2026-12-21 13:20] | Task: 三个滚动、布局回归脚本接进 CI

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 把已有的三个滚动、布局回归脚本接进 CI。

来自前端审计的「滚动和布局的回归脚本不在 CI 里」一项。

### 🛠 Changes Overview

**Scope:** `.github/workflows/ci.yml`、`apps/desktop`（`package.json`、`scripts/` 下三个回归脚本）、`pnpm-lock.yaml`、`docs/`

**Key Actions:**

- **依赖**：`apps/desktop` 的 `devDependencies` 加 `playwright-core@1.66.1`。它只有驱动库，安装时不下载浏览器。
- **三个脚本**（`test-conversation-scroll.mjs`、`test-composer-palette-layout.mjs`、`test-file-grant-scope-layout.mjs`）：
  - 直接 `import { chromium } from "playwright-core"`，不再从环境变量 `ACTSPACE_PLAYWRIGHT_MODULE` 指的路径里找 Playwright。
  - 都用 `chromium.launch({ channel: "chrome" })` 打开系统的 Chrome。原来滚动脚本用系统 Chrome，两个布局脚本用 Playwright 自带的浏览器。
- **授权范围脚本的夹具**：长目录名从 `long-unbroken-directory-name` 改成 `long_unbroken_directory_name`。连字符是可以换行的位置，原来的路径自己就能折行，去掉 `wrapOptions` 脚本照样通过；改成下划线之后去掉 `wrapOptions` 会报 `clipped scope label`。
- **CI**：`ci.yml` 加 `browser-regression`（「桌面端浏览器回归」）：`setup-workspace` → `pnpm build:deps` → 打印 Chrome 版本 → 三个脚本各一步。后两步不等前一步通过。列进了 `ci-gate` 的 `needs`，设了 15 分钟超时。
- **文档**：`docs/CICD.md`（工程 job 从十二个改成十三个、用 `setup-workspace` 的 job 从七个改成八个、加这个 job 的说明）、`docs/FRONTEND_VERIFICATION.md`（去掉环境变量的说法，写明三个脚本在 CI 里跑、本地只要有 Chrome）、`docs/exec-plans/tech-debt-tracker.md`（改「测试 / 渲染端」一行，加「测试 / 手动验收脚本」一行）。

### 🧠 Design Intent (Why)

- **为什么要接进 CI。** jsdom 不做布局，滚动位移、弹层有没有出视口、文字有没有被裁，渲染端的 Vitest 用例量不出来。这三个脚本原来要开发者自己装 Playwright、设环境变量、想起来才跑，所以没人跑：2026-12-21 在 `main` 上试，两个布局脚本因为本机没有 Playwright 自带的浏览器起不来。同一个目录里没接进 CI 的 `verify-trajectory-electron.mjs` 已经坏了（见遗留）。
- **为什么用系统的 Chrome。** GitHub 的 `ubuntu-latest` 镜像预装 Chrome，`channel: "chrome"` 直接用它，CI 里不用下载一百多 MB 的浏览器，也不用缓存。开发机上一般也有 Chrome。代价是 Chrome 的版本跟着镜像走，和 Electron 内置的 Chromium 156 不是同一个；job 里单独有一步打印版本号，结果变了先看它。
- **为什么是 `playwright-core` 而不是 `playwright`。** `playwright` 多出来的是测试框架和安装浏览器的入口，这里都用不上。
- **为什么单独一个 job。** 放进 `test-process`（`pnpm test:scripts`）的话，那个 job 已经要 7 分钟，而且 `node --test` 同时在跑几十个进程级测试，会和浏览器抢 CPU。单独一个 job 和别的并行，CI 总时长取最长的 Windows 构建（约 9 分钟），不会变长；失败了在 PR 上也一眼看得出是哪一类。代价是多占一个 runner，估计两分钟左右。
- **为什么后两步不等前一步。** 三个脚本查的是三处不同的界面，一个失败不代表另外两个也会失败。和 `build` 里 `--no-bail` 的用意一样：一次运行看到全部失败。
- **为什么没加失败截图。** 断言的报错里已经带了位移的像素数或整个弹层的坐标。等 CI 上真的出现只看报错查不出来的失败再加。

### 验证

- 三个脚本在 4 核 Linux、Chrome 157 上：清掉 Vite 的依赖缓存各跑 2 次、按 CI 的顺序和命令（`pnpm --filter @actspace/desktop test:*`）连跑 1 次，都通过，三个合计约 31 秒（15 + 10 + 5.5）。
- 四个核都被死循环占满时各跑 6 次，18 次全部通过（单次 19、13、6 秒上下）。
- 脚本会失败：各改一处产品代码再跑，跑完还原。
  - 滚动容器关掉滚动锚定 → `50px wheel moved content by -128px`。
  - `+` 面板去掉可用高度上限 → `card outside collision boundary`。
  - 授权范围弹层去掉宽度上限 → `popup outside viewport`；选项文字不换行 → `clipped scope label`。
- `ci.yml`：解析后 13 个工程 job 都带 `needs: changes` 和同一个 `if`，都列在 `ci-gate` 的 `needs` 里；`pnpm check:actions` 通过。
- `pnpm lint`、`pnpm check:test-suite`、`pnpm check:docs`、`pnpm check:current-docs`、`pnpm check:guard-data`、`npm run ci` 通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - GitHub runner 上的结果要看这个 PR 的 CI。runner 的 Chrome 版本、字体和本机不一样，本机通过不代表那边通过。
  - macOS 和 Windows 上没跑过这三个脚本（开发机本地跑的情况）。`channel: "chrome"` 在这两个系统上找的是默认安装位置的 Chrome。
- **遗留**（已登记到 `docs/exec-plans/tech-debt-tracker.md` 的「测试套件遗留」）：
  - `scripts/acceptance/desktop-layout.mjs` 没接进 CI。它在 `main` 上能跑通（43 秒），但要先另起一个 `dev:renderer`。
  - `apps/desktop/scripts/verify-trajectory-electron.mjs` 在 `main` 上已经跑不起来：写会话夹具时报 `Surface operation must not carry a node (old Session format)`。这次没有动它，它仍然靠 `ACTSPACE_PLAYWRIGHT_MODULE` 找 Playwright。

### 📁 Files Modified

- `.github/workflows/ci.yml`
- `apps/desktop/package.json`
- `apps/desktop/scripts/test-conversation-scroll.mjs`
- `apps/desktop/scripts/test-composer-palette-layout.mjs`
- `apps/desktop/scripts/test-file-grant-scope-layout.mjs`
- `pnpm-lock.yaml`
- `docs/CICD.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261221-1320-browser-regression-in-ci.md`
