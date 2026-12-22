# 问一个进程加载过哪些模块：`require.cache` 只有 CommonJS，要全就让进程打开调试器自己报

想知道一个 Node 或 Electron 进程到某一刻为止加载了哪些模块文件（量启动预算、确认某个大依赖没有被带进来），顺手的办法是看 `require.cache`。它只有 CommonJS 模块，ES 模块一个都不在里面，用它做检查会漏。要一份全的名单有两个办法：启动前注入加载钩子，或者让进程自己打开一次调试器。安装包的 Electron 注入不了钩子，只剩后一个。

关联：`docs/histories/2026-12/20261220-2139-desktop-main-startup-budget.md`。

## 三种取法看到的不一样

| 取法 | 看得到什么 | 限制 |
|---|---|---|
| `require.cache` | CommonJS 模块。被 ES 模块 `import` 进来的 CommonJS 包也在里面 | ES 模块不在里面，不管是静态 `import` 还是 `import()` 进来的 |
| 加载钩子：`node:module` 的 `registerHooks({ load })`，用 `--import` 或 `-r` 在启动前装上 | 装上之后加载的每个文件，JSON 也算 | 要赶在第一个模块加载之前；进程的启动参数得由你来定 |
| 进程内调试器：`node:inspector` 的 `Session`，发 `Debugger.enable` | 进程里现有的每个脚本，CommonJS 和 ES 模块都有，事后问也行 | JSON 不是脚本，不在里面 |

2026-12-20 量的时候，桌面主进程从启动到输入框能用加载 267 个脚本文件。同一次启动里三种取法对过：

- 调试器报 267 个；加载钩子记到 268 个，多的那一个是 `apps/desktop/package.json`。
- `require.cache` 里只有其中 190 个。另外 77 个是 ES 模块，大半是当时的 `@actspace/agent-host/admin` 带进来的会话日志、JSONL 持久化、插件制品核对和 cordis（这条依赖第二天拿掉了，主进程现在加载 202 个文件，其中仍有 ES 模块）。主进程当时加载的四个第三方包里，`require.cache` 只看得到 `ws`。

`require.cache` 能查出 TypeScript 编译器有没有被加载，是因为 `typescript` 恰好是 CommonJS 包。换成一个 ES 模块写的大依赖，同样的检查会说「没有加载」。

## 安装包里注入不了钩子

Host 的启动预算用的是加载钩子（`scripts/startup-trace-hook.mjs`，`node --import`），因为 Host 是我们自己用 `node` 启动的。桌面端从源码启动时也能注入：`electron -r <钩子> apps/desktop`，处理 `-r` 的是 Electron 自带的启动器。

安装包里没有那个启动器：

- 可执行文件带 `-r <钩子>` 启动，应用照常起来，钩子没有被加载，也不报错。
- 放进 `NODE_OPTIONS`，Electron 打印 `Most NODE_OPTIONs are not supported in packaged apps`，同样不加载。

所以「从源码量一套数、安装包里量不了」和「安装包里只看 `require.cache`」都不是好结果。

## 稳定的做法

让被量的进程在该报告的那一刻自己列出来。调试器一打开，会把进程里已有的脚本逐个报一遍，而且是在 `post` 返回之前报完，不用等：

```ts
import { Session } from "node:inspector";

function loadedScripts(): string[] {
  const urls: string[] = [];
  const session = new Session();
  session.connect();
  session.on("Debugger.scriptParsed", ({ params }) => { if (params.url.startsWith("file:")) urls.push(params.url); });
  session.post("Debugger.enable");
  session.post("Debugger.disable");
  session.disconnect();
  return urls;
}
```

用的时候注意三点：

- 只留 `file:` 开头的。其余是 Node 和 Electron 内置的脚本（`node:internal/...`），这一次有 190 多个。
- Electron 从源码启动时，名单里多一个它自带启动器的 `default_app.asar/main.js`，不是产品的代码，汇总时去掉。安装包里没有这一个。
- 放在只有验收才走的路径上。桌面端是 `apps/desktop/src/main/verify-desktop.ts`，`ACTSPACE_VERIFY_DESKTOP=1` 时才加载；列一次约 60 毫秒。

这样源码和安装包走同一条路，量到的数可以直接比：当时两边都是 267 个文件，字节数相同，一份上限管两处（`scripts/check-startup-budget.mjs` 的 `measureDesktopMain`）。

## 怎么验证

- 换取法时，和另一种对一遍名单，差的每一个文件都要说得出原因。
- 做反向核对：在启动路径上的编译产物顶部加一行 `import "<某个包>"`，看检查是不是失败，报的是不是这个包。CommonJS 包和 ES 模块写的包各试一个：这次试的是 `typescript`（CommonJS，8,899 KB）和 `@deepseek-ai/cordis-plugin-timer`（ES 模块，3,961 字节），两个都报了出来。

## 自检

1. 这份「加载了什么」的名单是从哪里取的？如果是 `require.cache`，被检查的代码里有没有 ES 模块？
2. 要量的进程，启动参数是不是由我们来定？安装包的可执行文件不是。
3. 源码和安装包是不是用同一种取法量的？不是的话，两边的数不能放在一起比。
