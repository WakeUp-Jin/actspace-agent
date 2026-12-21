## [2026-12-20 17:35] | Task: 安装包瘦身：只有渲染端用的依赖不再装进安装包

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 安装包瘦身：只有渲染端用的依赖不再装进安装包（估算约 89 MB）

这一项来自前端审计，是用户选中的后续之一。

### 🛠 Changes Overview

**Scope:** `apps/desktop/package.json`、`pnpm-lock.yaml`、`scripts/check-desktop-runtime.mjs` 和它的测试、契约矩阵（生成文件）、`.github/dependabot.yml`（只改注释）、文档。没有改任何运行时代码。

**Key Actions:**

- **48 个依赖从 `dependencies` 挪到 `devDependencies`**（`apps/desktop/package.json`）：React 和 React DOM、7 个 Radix 组件、`lucide-react`、`@tanstack/react-virtual`、CodeMirror 和 Lezer 的 9 个包、`mermaid`、`katex`、`highlight.js`、`dompurify`、Markdown 渲染那一串 18 个包（`react-markdown`、`unified`、`remark-*`、`rehype-*`、`mdast-*`、`micromark-*`、`hast-util-to-jsx-runtime` 等）、ProseMirror 的 6 个包。
  - `dependencies` 里留下 6 个：`@actspace/shared`、`@actspace/client`、`@actspace/agent-host`、`@actspace/sandbox`、`@actspace/python-runtime`、`ws`。主进程的编译产物 `require` 的就是这 6 个包（加 Node 内置模块和 `electron`）。
  - ProseMirror 的 6 个包只有 `test/editor-poc.test.tsx` 在用，没有删：输入框的 `@` 文件引用计划用它做（技术债里有登记）。审计里「可以连测试一起删」的说法不对。
- **`pnpm-lock.yaml`**：只有 `apps/desktop` 这一段里的 48 个条目换了分类。包的集合、版本范围、解析出来的版本都没变，这一段之外的内容（`packages`、`snapshots`、`overrides` 等）和 main 逐项相同。
- **契约矩阵**（`agent-contract-matrix.generated.md`）重新生成：它读各包的依赖，`@actspace/desktop` 一行的依赖列变成 6 个。
- **守卫加上反方向**（`scripts/check-desktop-runtime.mjs`）：原来只查「主进程和 preload 引用的包必须写在 `dependencies` 里」。现在在源码模式下多查一条：`dependencies` 里的每个包都要被 `src/main` 或 `src/preload` 的非测试代码引用，只有类型的 import 不算；报错里写明该挪到 `devDependencies`。这个检查在 `npm run ci` 里，每个 PR 都跑，不用装依赖。
  - 打包模式（带部署目录）不查这一条：preload 已经被 esbuild 打成一个文件，从编译产物看不出它引用过什么。
- **测试**（`scripts/test/desktop-runtime.test.mjs`）加 1 条：只在渲染端、测试文件、类型 import 里出现的包写在 `dependencies` 会报错并点名；换成 preload 引用、`import x = require()`、`require()` 之后通过；打包模式不做反向检查。
- **文档**：
  - `docs/CICD.md`：运行时引用检查补上反方向的规则；打包一条写明桌面端的生产依赖只有主进程和 preload 用到的包；Dependabot 一段说明「开发依赖」一组里现在也有渲染端的库。
  - `.github/dependabot.yml`：原来的注释说开发依赖「不进安装包」，现在不准确，改成如实的说法。分组规则没动。
  - 前端新功能开发清单 §4 加一行：渲染端用的第三方包加在 `devDependencies`。
  - 发布记录、技术债、性能待办（见下面「顺带的收尾」和「遗留」）。
- **合并 main 时的两处文档冲突**（#204、#205 合并之后）：发布记录里 2026-12-20 的标题和「改进」两边各写了一版，合成一条。性能待办的「启动」表两边都加了一行 S6，main 的那一行保留；这个分支的那一行（桌面主进程加载 TypeScript）重新量过之后已经不成立，改记到已完成表。
- **顺带的收尾（只有文档）**：这一批里已经合并的三个 PR（三个前端小修、长会话流式、切换会话）当时都没写发布记录，约定最后一起补，这里补上。性能待办里「历史消息的入场动画留在动画时间线上」（L1）随切换会话一项做完了，从待做表里拿掉并写明去向；补上两项合并之后一起量的流式数字；「见已完成表最后一行」改成按名字指。

### 🧠 Design Intent (Why)

- **为什么这些包不用装进安装包**：打包时 `pnpm deploy --prod` 把 `dependencies` 里的每个包连同它们的依赖整个装进安装包的 `node_modules`。渲染端由 Vite 打进 `dist`，窗口用 `loadFile` 加载，开着沙箱、关着 Node 集成，读不到 `node_modules`。所以这些库在安装包里各有两份：一份打在 `dist` 里在用，一份原样躺在 `node_modules` 里没人读。
- **为什么是挪到 `devDependencies` 而不是改打包脚本**：这就是 `devDependencies` 的本意（构建时需要、运行时不需要），`pnpm deploy --prod` 自己就会跳过，不用在打包脚本里再维护一份排除名单。
- **为什么要加反方向的守卫**：原来的检查只拦「少写了」，不拦「多写了」，所以这 48 个包一直留在 `dependencies` 里没人发现。以后有人按习惯 `pnpm add` 一个渲染端的库，CI 会直接告诉他该写到哪里。
- **Dependabot 的分组规则为什么没动**：挪过去之后，只在桌面端用的 38 个渲染端库（另外 10 个在 `apps/web`、`apps/site` 里仍是生产依赖）的小版本和补丁更新会进「开发依赖」那一组。要不要给它们单独分一组是取舍（多一个 PR 对少一层区分），留给用户定，这里只把注释和文档改成如实的说法。

### 验证

- **两份安装包逐文件对比**（Linux x64，本机）。用同一个工作区路径把 main 和这个分支各完整打一次包（`scripts/release-package.sh`）。量了两次：第一次在分支的起点上，第二次在合并 #204、#205 之后。下表是第二次的数，main 是 `103464a9`，这个分支是 `949d1e7c`：

| | main | 这个分支 | 差 |
| --- | --- | --- | --- |
| 下载包 `actspace-desktop-linux-x64.tar.gz` | 352,993,310 字节 | 325,006,021 字节 | −27,987,289 字节（−7.9%） |
| 解开之后 | 874.4 MB，32,877 个文件 | 780.5 MB，19,916 个文件 | −93.9 MB（−10.7%），−12,961 个文件 |
| 其中桌面端的 `node_modules` | 153.3 MB，18,448 个文件，504 个包 | 59.4 MB，5,487 个文件，140 个包 | −93.9 MB，−364 个包 |

  - 第一次的数：下载包 352,959,172 → 324,967,878 字节，少 27,991,294 字节。解开之后少的字节数（93,920,662）和文件数（12,961）两次完全相同。
  - 少掉的 12,961 个文件全部在 `resources/app/node_modules/` 下面。最大的几个：`mermaid` 25.3 MB、`cytoscape-fcose` 8.7 MB、`highlight.js` 两个版本 5.5 + 5.4 MB、`cytoscape` 5.4 MB、`react-dom` 4.5 MB、`katex` 4.0 MB、`lucide-react` 3.5 MB。
  - 两份里都有的文件，内容不同的只有 5 个：`package.json`，以及桌面端和本机服务各自的 `node_modules/.modules.yaml`、`.pnpm/lock.yaml`（pnpm 自己的记录）。渲染端的 `dist`（304 个文件）、主进程和 preload 的 `dist-electron`（51 个文件）、本机服务、Python 运行时、Electron 本身都逐字节相同。
  - 文件大小的 MB 都是 1,000,000 字节。审计写的「约 89 MB」是按 1,048,576 字节算的，按那个算法实测是 89.6 MB，和估算对得上；下载包是压缩过的，少 28 MB。
  - 第二次打包之后 main 又合进 #207、#208，它们只改包 README 的检查脚本和测试、`packages/README.md` 和文档，都不进安装包，没有再打。
- **仓库自己的成品验证**（`scripts/desktop-release.mjs verify`，就是发布流程里「解压成品并运行原生验证」那一步）对这个分支两次打出来的下载包各跑了一遍：都是 6 条全过，包括「窗口挂载、预加载桥和本机服务就绪、正常退出」。
- **在打出来的应用里看界面**（Xvfb，解开下载包，全新的数据目录）：用包里的命令行以假模型落一个会话，把回复换成带表格、代码块、行内和块级公式、Mermaid 图、任务列表的 Markdown，再启动桌面端打开它，然后打开设置页。两次打出来的包各走了一遍，结果相同。
  - 代码高亮、公式（3 个 KaTeX 字体加载成功）、Mermaid 图（3 个节点）、表格、任务列表都渲染出来了，设置页正常。
  - 窗口出现之后页面请求了 28 个文件，全部在 `resources/app/dist/` 下面。
  - 第一次对 main 的包也跑了同一套，结果逐项相同。
  - 每次的控制台都有同一条报错（`Live event listener failed`），是 main 上已有的问题，和这次改动无关，见遗留。
- **合并 #205 之后，桌面主进程不再加载 TypeScript 编译器**（原来登记为遗留，见下面）。#205 把 `@actspace/cordis-adapter` 里的 `import ts` 改成第一次解析模块时才加载。在第一次（#205 之前）和第二次（#205 之后）打的两份安装包里量，两份里主进程的编译产物逐字节相同：
  - 用自带的 Electron 以 Node 模式单独加载主进程的入口 `@actspace/agent-host/admin`，挂一个加载钩子记下每个被加载的模块：第一份里有 `typescript/lib/typescript.js`，第二份里没有。
  - 同一个入口，两份轮流各跑 15 次取中位数：237 毫秒 → 52 毫秒，常驻内存 142 MB → 107 MB。第一份里把 `typescript` 换成空模块是 55 毫秒、108 MB，第二份就是这个水平。
  - 两份轮流各启动 7 次桌面端，到输入框可用时看主进程：模块缓存里原来有 `typescript`，现在没有；常驻内存 207 MB → 174 MB。
- **守卫**：`node --test scripts/test/desktop-runtime.test.mjs` 4 条通过。变异（都已还原）：把 `package.json` 换回 main 的版本，检查失败并列出 48 个包；打包模式下也做反向检查、只有类型的 import 也算引用、去掉反向检查，三次都是新加的那条用例失败。
- **依赖改动牵连的检查**：`node scripts/contract-matrix/generate.mjs --check`、`node scripts/check-package-boundaries.mjs`、`node scripts/generate-desktop-build-graph.mjs --check` 通过；`pnpm install --frozen-lockfile` 通过。
- **全量**：`pnpm test` 119 个单元通过，跑了两次：第一次合并 main 之后（`1dcb75df`），并入 #204、#205、#207 之后又跑了一次（`4f8330dd`）。第二次之后这个分支自己只改了文档，另外并入了 #208，它改的检查脚本的 15 条测试在并入之后通过。`npm run ci`、`pnpm lint`、桌面端 `typecheck`、`pnpm check:docs` 在最终的提交上通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - macOS 和 Windows 的安装包没有在本机打。这次改到了 `apps/desktop/package.json`，发布流程会在 PR 上把四个平台各打一次包并跑成品验证，结果以 PR 上的为准。
  - 打出来的应用里只走了会话（Markdown、代码、公式、图）和设置页。Markdown 编辑器（CodeMirror）、轨迹、Space 这些按需加载的页面没有逐个点开；依据是渲染端的 `dist` 和 main 逐字节相同，页面又读不到 `node_modules`。
  - Dependabot 会怎么分组是按它的规则推出来的（一个包只要在任何一个 `package.json` 的 `dependencies` 里就算生产依赖），要等它下一次开 PR 才能看到实际结果。
- **遗留**（除了写明已经不在的一条，都登记在技术债里）：
  - **安装包里还能省的**：评估用的 Linux 命令行包每个平台都放了内容相同的两份（每份 35–38 MB）；桌面端的 `node_modules` 还剩 59.4 MB，主进程实际用得到的只有一小部分，其余是跟着 `@actspace/agent-host` 进来的模型 SDK；在跑过增量构建的工作区里打包会带上 `.tsbuildinfo`（10.7 MB，CI 上没有）。
  - **主进程启动时加载 TypeScript 编译器，这一条已经不在了。** 第一次打包时量到主进程顺着 `@actspace/agent-host/admin` 的依赖链加载了它（9.1 MB 的一个文件，自己用不到；多花 187 毫秒，常驻内存多 26–34 MB），当时登记在性能待办里。#205（性能待办 S1）合并之后重新量，已经不加载，见上面「验证」里「合并 #205 之后」一条；性能待办里改记在已完成表「启动 S1，桌面主进程」一行。桌面主进程不在启动预算里，这一条是打安装包时手工量出来的。
  - **main 上已有的一条控制台报错**：本机服务通知会话列表变化时，页面里会话状态的订阅者因为事件不带会话 id 抛错，每次都往 `desktop-v2.log` 里写一条。
  - Dependabot 要不要给渲染端的库单独分一组，没有定。

### 📁 Files Modified

- `apps/desktop/package.json`
- `pnpm-lock.yaml`
- `scripts/check-desktop-runtime.mjs`
- `scripts/test/desktop-runtime.test.mjs`
- `docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md`
- `.github/dependabot.yml`
- `docs/CICD.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/releases/feature-release-notes.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/exec-plans/perf-backlog.md`
