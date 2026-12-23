## [2026-12-23 14:21] | Task: 启动主题的测试偶尔失败：等到的是中途那次写入

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB），Node.js 22.24.0，pnpm 10.33.0`

### 📥 User Query

> 没有单独的用户指令。

跟进自己的 PR（#258，只改官网的依赖）的 CI 时看到的：「桌面端测试 (1/3)」失败，失败的是 `apps/desktop/src/main/test/startup-theme.test.ts` 里的 `still applies the theme when the file cannot be written`，报 `expected "vi.fn()" to be called 2 times, but got 5 times`。这份测试是 2026-12-19 修深色主题启动闪白时一起写的（#188），和 #258 的改动无关。查了它加进来之后所有失败过的桌面端测试任务（68 个），这是它第一次失败。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 主进程的一份测试（不改产品代码），学习沉淀一篇

- **原因**：`StartupTheme.set` 把写入排成一队，一次写完再写下一次。`keeps the last choice when the theme is switched several times in a row` 这条用例连着设 `dark、light、dark、system、light`，等文件内容变成 `light`，过 20 毫秒再确认一次。`light` 在第 2 次就出现了：写入慢的时候，等到的是第 2 次，后面三次还没写。之后分两种：
  - 后三次在那 20 毫秒里写进去：这条用例自己在最后一步失败，读到的是 `dark`、`system` 或者刚清空的文件。
  - 后三次更晚：这条用例通过，临时目录随后被删，后三次写入都失败，各记一条日志。`log` 是 `describe` 里共用的一个 mock，只在每条用例开始前清空，这三条记到了再后面那条用例上。那条用例自己该记 2 条，加上这 3 条正好是 5 条。CI 上是这一种。
- **改动一**：顺序改成 `dark、system、dark、system、light`。`light` 只有最后一次才写，等到它就说明前四次已经写完，用例结束时没有还在排队的写入。
- **改动二**：`log` 每条用例新建一个，不再共用一个、开始前清空。
- **学习沉淀**：补进 `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md`（「让验证能失败」）第 6 节和自检第 8 条，索引里的标题跟着改。没有新建文章。

### 🧠 Design Intent (Why)

- **为什么不加长等待、不给用例加重试**：那只是让它更少失败。原来的用例还有一个更要紧的问题：把实现改成「只写前两次，后面的都丢掉」，它 9 条全过。它没有验到自己名字里说的那件事。改了顺序之后，同样改坏的实现会让这条用例失败。
- **为什么不给 `StartupTheme` 加一个「等写完」的方法**：产品代码里没有地方用得上，只为测试开一个公开方法不值。换一下顺序，「等到最后的值」就等于「都写完了」。
- **两处改动各管什么**：只改顺序就能消掉上面两种失败；只换 `log` 还会剩第一种。留着「每条用例一个 `log`」是为了一条用例真的失败时不连带别的：每次写入都卡 270 毫秒时（五次写入超过了 1 秒的等待，这条用例本来就该失败），共用 `log` 会多报一条无关的失败，每条用例一个就不会。
- **测试里的两行注释**：顺序为什么不能随便换、`log` 为什么不共用，从代码里看不出来，所以各留了一句。

### 验证

- **先复现**：给 `writeFile` 包一层，数据写进去之后晚一些才返回，不改仓库里的文件。只卡第 2 次写入 100 或 150 毫秒，得到的就是 CI 上那一条报错，用例名、条数、行号都一样。一共试了 38 种（只卡第 1 到 5 次中的一次，各 6 档时长；每次都卡，8 档时长），改之前失败 6 种，两种失败都出现了。
- **改之后**：同样 38 种全部通过。
- **两处改动分开试**：只换 `log`，38 种里还有 1 种失败（每次都卡 30 毫秒，那条用例自己在最后一步失败）；只改顺序，38 种全过。
- **不注入延迟，只加负载**（磁盘和 CPU 都压满）：改之前 60 次里失败 3 次，都是那条用例自己在最后一步失败；改之后 210 次全过。
- **变异检查**：实现改成只写前两次，改之前的用例 9 条全过，改之后的用例失败。
- **其它检查**：`pnpm lint`、`npm run ci`、`pnpm typecheck`、`check:docs`、`check:current-docs`、`check:guard-data`（没有放宽）、改到的两份学习文档的 markdownlint 通过。桌面端全部测试通过：376 个文件里 374 个通过、2 个本来就跳过；4262 条里 4251 条通过、4 条是标了「预期失败」的、7 条本来就跳过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：CI 那一次写入为什么慢，确认不了，日志里只有条数。能确定的是第 2 次的数据落盘之后，第 3 次过了几十到一百多毫秒才开始写；整体慢和单独卡一次都会这样。本机量过重写同一个小文件的用时：空闲时一次的中位数是 0.09 毫秒；磁盘压满时 3708 次里有 105 次超过 20 毫秒，最长 76 毫秒。
- **遗留**：同一份测试里「等 20 毫秒，确认没有写文件」的两条（`starts with the system theme…`、`does not rewrite the file…`）是固定等一会儿再看。它们不会偶尔失败，但磁盘很慢时实现改坏了也可能看不出来。没有改，也没有登记技术债：正常速度下一次写入远不到 1 毫秒，20 毫秒够用。

### 📁 Files Modified

- `apps/desktop/src/main/test/startup-theme.test.ts`
- `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md`
- `docs/learnings/README.md`
- `docs/histories/2026-12/20261223-1421-startup-theme-test-flake.md`
