## [2026-12-20 21:07] | Task: 量装了自写插件时的 Host 启动，导入表先不跨启动保存，加一条守卫

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> 后续项里选了「量一次装了 Agent 写的插件时的 Host 启动，再决定导入表要不要跨启动保存」，单独一个 PR。

### 🛠 Changes Overview

**Scope:** `scripts/test`（一条进程级用例、一个探针、夹具多两个选项）、`scripts/perf-guards.json`、文档

**Key Actions:**

- **[测量]**: 用 `scripts/test/fixtures/plugin-edit-host.mjs` 的夹具准备三个数据目录：没装自写插件；一个 Agent 名下装了 2 个插件包（从官方模板新建的字数统计工具，加一份改过的读文件工具，共 6 个模块、27,870 字节）；同样两个包批准在底座上（把那个 Agent 的 `approved.json` 复制成 `harness/state/approved.json`，Agent 名册出现之前的数据就是这个样子）。三个目录交替各启动 7 次真实的 `actspace host serve`，每次记启动到就绪、建会话、那个 Agent 的会话第一轮的用时和常驻内存，以及 TypeScript 是什么时候加载的、解析了几次（临时给构建产物里的 `scanModuleImports` 加了计数，量完还原）。取中位数。
- **[守卫]**: `scripts/test/plugin-edit-process.test.mjs` 加第 16 条：装好插件包之后重启 Host、建那个 Agent 的会话，TypeScript 没有被加载；再跑一轮调用插件的工具，确认插件确实装在这个 Host 上。第一个 Host（构建插件包要用 TypeScript）用同一个探针，确认探针看得到加载。登记进 `scripts/perf-guards.json` 的 `plugin-import-tables`。
- **[探针]**: 新文件 `scripts/test/fixtures/typescript-load-probe.mjs`，用 `node --import` 只装进 Host 进程，把加载到的 TypeScript 文件记到指定的文件里。夹具的 `startHost` 多了 `nodeArgs`、`env` 两个选项。
- **[文档]**: 性能清单的 S6 换成量到的数和结论；`cordis-adapter` 的 README 写明自写插件什么时候准入，守卫一段补上第 16 条。发布记录没有动：里面「没有安装 Agent 写的插件时」这个限定对底座上的旧数据仍然成立。

### 🧠 Design Intent (Why)

**量到的数**（中位数）：

| | 没装自写插件 | 在某个 Agent 名下 | 在底座上 |
| --- | --- | --- | --- |
| 启动到就绪 | 915 毫秒 | 922 毫秒 | 1,270 毫秒 |
| 就绪前加载 TypeScript、解析模块 | 否，0 次 | 否，0 次 | 是，6 次 |
| 就绪时常驻内存 | 166 MB | 165 MB | 212 MB |
| 建会话 | 22 毫秒 | 21 毫秒 | 21 毫秒 |
| 那个 Agent 的会话第一轮 | 528 毫秒 | 867 毫秒 | 529 毫秒 |
| 第一轮里加载 TypeScript、解析模块 | 0 | 275 毫秒、6 次共 34 毫秒 | 0（启动时已经做了） |
| 第一轮之后常驻内存 | 183 MB | 233 MB | 229 MB |

**结论。** 原来的判断（性能清单 S6）是「装了自写插件，Host 启动时要解析它的模块」。实际上要看插件批准在哪里：

- 在某个 Agent 名下：Host 启动和建会话都不准入它，启动用时和内存与没装时一样。准入发生在那个 Agent 的会话第一次运行、装配它的 Harness 的时候（`packages/composition/boot/src/harness-mount.ts` 的 `prepareMount`）：第一轮多约 0.34 秒，之后常驻内存多约 50 MB。2026-12-04 有了 Agent 名册之后，普通会话里的修改批准后长出一个新 Agent，新写的插件都在这一种里。
- 在底座上：启动器每次启动都读 `harness/state/approved.json`，就绪之前就准入，启动多约 0.36 秒，就绪时常驻内存多约 46 MB。按现在的设计新的修改不会再落到底座上；只有名册出现之前（2026-12-01 到 12-03 的版本）写的、又没有经过当时那次迁移的数据才有（迁移入口后来随服务边界的改造拿掉了，服务启动时直接读根目录的批准记录，见 `docs/design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md` 8.1）。

两种都是一个 Host 进程里只解析一次。

**为什么先不跨启动保存导入表。** 能省的是每个 Host 进程一次的约 0.35 秒和约 50 MB。代价有两个：准入现在是每个进程都从模块的字节重新算出导入再核对，保存之后变成信数据目录里的一份表，表被改了、坏了，核对就跟着错；解析规则会变（同时在做的导入核对修复就让有语法错误的模块从通过变成拒绝），旧规则算出的表要能作废。做不做留给用户定，记在性能清单 S6（待拍板）。

**worker 线程省不了多少。** 原来打算建议「把解析放进用完就退出的 worker 线程，内存能还回去」，量了一下不是这样：全新的裸 Node 进程里加载 TypeScript、把一个 15 KB 的模块解析 6 次，进程内做常驻内存 45 → 126 MB 并留在那里；放进 worker 做，worker 退出 1 秒后是 87 MB（各 3 次，每次差 2 MB 以内）。只还回一半左右，用时不变。所以要把这部分内存全部省掉，只有不加载 TypeScript 这一条路，也就是保存导入表。

**为什么加守卫。** 启动预算量的是全新的数据目录，里面没有自写插件。以后如果有人把 Agent 名下插件的准入挪到启动时做（比如为了早点报出坏掉的插件），用了自写插件的用户每次启动会多约 0.35 秒、多约 46 MB，预算看不出来。第 16 条守住「某个 Agent 名下有自写插件时，启动和建会话不加载 TypeScript」。不守「第一轮会加载」和「底座上的会在启动时加载」：这两条是代价，不是保证，以后能省掉更好。

**为什么先等 0.5 秒再断言。** 断言的是「没有发生」。启动或建会话如果留了后台工作，紧接着检查可能赶在它前面。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 4 核 Linux 上量过；macOS、Windows 上的数没有量。
  - 只量了 6 个模块、27,870 字节这一种大小。解析用时大致随字节数增长，更大的插件包没有量。
  - 应用升级后的第一次准入没有量。共享模块变了，插件包要先重新检查、重新构建（`plugin-manager` 的 `refreshSelection`；Agent 名下的在它的 Harness 装载时做，底座上的在 Host 启动时做），会比上面的数慢。
  - 底座上的那个数据目录是把 Agent 的批准记录复制到根目录合成的，不是真的旧版本留下的数据。确认过的是：这样启动之后，普通会话里有插件包的工具。
  - 数是在 `main`（`62de66291`）上量的。同时在做的导入核对修复（#211）改了解析的方式，没有改解析的次数和时机。
- **遗留**：准入多占的约 50 MB（Agent 名下的从第一轮起，底座上的从启动起）和约 0.35 秒，记在 `docs/exec-plans/perf-backlog.md` 的 S6，状态是待拍板。

### 📁 Files Modified

- `scripts/test/plugin-edit-process.test.mjs`
- `scripts/test/fixtures/plugin-edit-host.mjs`
- `scripts/test/fixtures/typescript-load-probe.mjs`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
- `packages/composition/cordis-adapter/README.md`
