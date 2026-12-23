# Preload bridge 与 Mock 规范

验证方式（mock 场景表）见[前端验证约定](../../FRONTEND_VERIFICATION.md)。

renderer 与 Electron main 之间只有一条通道：`window.actspace`。它的全部成员由一份契约生成，preload、main、mock 和测试都以这份契约为准。

main 自己只处理要用 Electron 的成员（窗口、对话框、系统打开、资源监控、本地更新、快捷唤起、朗读播放）。其余成员按路由表转给本机服务的 Host 协议方法，业务逻辑在服务里。

## 1. 结构

| 位置 | 作用 |
| --- | --- |
| `packages/util/shared/src/desktop-bridge/contract.ts` | **契约**：`desktopBridgeContract`，按业务域分组，每个成员一条 spec。唯一事实来源 |
| `packages/util/shared/src/desktop-bridge/types.ts` | spec 构造函数（`invoke` / `invokeWithDefault` / `event` / `send` / `local`）与类型推导（`BridgeOf`、`SpecInput`、`SpecOutput`、`SpecPayload`） |
| `packages/util/shared/src/desktop-bridge/routes.ts` | **路由表**：`desktopBridgeRoutes`，每个成员归谁处理。`electron` 只在主进程；`host` 转给同名协议方法；`adapter` 由主进程翻译成已有的协议方法；`split` 结合原生操作和服务请求，先后顺序与是否调用服务由具体分支决定（选目录可直接返回，显示资料文件先向服务取路径）；`hostEvent` / `sessionEvent` 是服务事件转给界面；`preload` 是 `local` 成员。类型要求契约里每个成员都登记 |
| `packages/util/shared/src/desktop-bridge/build-bridge.ts` | `buildBridge(contract, transport, locals)`：按契约生成冻结的 bridge 对象。preload 和 mock 共用 |
| `apps/desktop/src/preload/index.ts` | 用 `ipcRenderer` 作为 transport 调 `buildBridge`，`exposeInMainWorld("actspace", bridge)`。不写任何业务逻辑 |
| `apps/desktop/src/main/ipc/registry.ts` | `createIpcRegistrar`：`ipc.handle(contract.域.成员, handler)` / `ipc.on(...)`，统一做 sender 校验、guard、middleware、错误包装 |
| `apps/desktop/src/main/ipc/direct.ts`、`apps/desktop/src/main/remote-hosts/` | 按路由表转发：`registerDirect` 是一对一转发的成员，`remote-hosts/desktop-adapter.ts` 及同目录文件是要翻译、要订阅或要拆两半的成员 |
| `apps/desktop/src/main/ipc/guards.ts` | `IPC_INPUT_GUARDS`：channel → 入参 guard，覆盖契约里的每个 invoke；注册器按 channel 自动套用，查不到就拒绝注册 |
| `apps/desktop/src/renderer/api/bridge.ts` | renderer 访问 bridge 的唯一入口：`getBridge()`、`hasPreloadBridge()`、`installBridge()`、`domainApi()` |
| `apps/desktop/src/renderer/api/<域>.ts` | 每个域一个转发对象，如 `sessionsApi`、`hostsApi`、`eventsApi`（文件名用短横线：`quick-open.ts`、`english-learning.ts`、`browser-bridge.ts`） |
| `apps/desktop/src/renderer/api/sessions.ts` | 另含会话投影：`createSession`、`forkSession`、`getSession`、`getSessionToolDetail` 在 renderer 里把原始 projection 转成 UI 形状 |
| `apps/desktop/src/renderer/mock/` | 浏览器开发模式与测试用的完整 mock bridge |
| `apps/desktop/src/renderer/test/helpers/bridge.ts` | 测试打桩：`setupBridge`、`overrideBridge`、`resetBridge` |

## 2. 契约约定

- 成员按业务域分组：`app`、`sessions`、`workspaces`、`hosts`、`settings`……事件统一放在 `events` 域。
- channel 字符串只来自 shared 的常量表（`RUNTIME_FIXED_RENDERER_CHANNELS`、`RESOURCE_MONITOR_CHANNELS`、`ENGLISH_LEARNING_CHANNELS`、`HOST_IPC`），契约里不写字面量。
- 五种 spec：

| 构造函数 | 方向 | 生成的方法 | 说明 |
| --- | --- | --- | --- |
| `invoke<I, O>(channel)` | renderer → main，有返回 | `(input: I) => Promise<O>` | `I = void` 时无参 |
| `invokeWithDefault<I, O>(channel, default)` | 同上 | `(input?: I) => Promise<O>` | 不传入参时用默认值，如 `sessions.listPage()` |
| `event<P>(channel, defaultPayload?)` | main → renderer | `(listener) => unsubscribe` | main 发送空 payload 时，listener 拿到默认值 |
| `send<I>(channel)` | renderer → main，无返回 | `(input: I) => void` | 原生主题 `appearance.setNativeTheme`、资源浮窗专用 `resourceMonitor.setFloatLayout` / `closeFloat`、全量替换观察集合的 `sessions.setObserved` |
| `local<F>()` | 不经 IPC | 由 preload / mock 提供实现 | 只用于必须在 preload 里同步完成的能力：`dialogs.getPathForFile`（`webUtils`）、`appearance.setUiZoom`（`webFrame`） |

- `buildBridge` 缺少某个 `local` 实现时直接抛错，不暴露调用即崩的成员。
- bridge 对象及每个域都是冻结的；没有扁平别名，也没有 `window.actspaceHosts`。

## 3. renderer 访问约定

- 组件、hook、store 只 import `api/<域>`，例如 `import { hostsApi } from "../api/hosts"`，再调用 `hostsApi.call({ hostId, method, params })`。
- `window.actspace` 只允许出现在 `main.tsx`、`api/bridge.ts`、`mock/**`、`test/**`。`pnpm check:renderer-bridge` 负责拦截，已接入根 `pnpm test`。它能识别成员访问、可选链、`(window as X).actspace`、下标访问和解构。同一脚本还检查 `api/bridge` 的导入：只有 `api/**`、`main.tsx`、`bridge-bootstrap.ts`、`mock/**`、`test/**` 可以导入它，业务代码不能绕过 `api/<域>` 直接用 `getBridge()`。
- 不做 bridge 存在检查：不写 `window.actspace?.x`、`if (!bridge.x) return`，也不写「当前环境不支持」之类的降级分支。bridge 要么完整，要么启动阶段就进入致命错误页（见 §6）。
- `domainApi(domain)` 在**调用时**才取 `getBridge()`，所以测试替换 bridge 后不需要重新 import 模块。

## 4. 新增一个 IPC 能力

1. **channel 常量**：在对应常量表里加 key 和 channel 字符串。
2. **契约成员**：在 `desktopBridgeContract` 的合适域里加一行，例如 `archive: invoke<S.SessionArchiveInput, S.SessionArchiveResult>(CH.archiveSession)`。新域需要同时新增 `renderer/api/<域>.ts`（`export const <域>Api = domainApi("<域>")`）。
3. **路由和实现**：在 `desktopBridgeRoutes` 里登记这个成员归谁。业务逻辑写成服务里的协议方法（在 `packages/util/shared/src/host-protocol/` 加方法，由对应的插件注册），main 只转发；只有要用 Electron 能力时才在 main 里写处理。然后在 main 注册：
   - invoke 成员：`ipc.handle(contract.域.成员, (input, event) => …)`，入参和出参类型由契约推导；
   - send 成员：`ipc.on(contract.域.成员, (input, event) => …)`，`input` 是 `unknown`，listener 自己校验；
   - event 成员：main 用常量 `webContents.send(CONST.key, payload)` 发送。
4. **guard**：每个 invoke 成员都必须在 `IPC_INPUT_GUARDS` 里登记：无入参的用 `NO_INPUT`，有入参的用 `shape(...)` 写出字段形状。漏登记时 `ipc-guards.test.ts` 会失败，main 启动时注册器也会抛 `Missing IPC input guard`。同时在 `apps/desktop/src/main/test/ipc-guards.test.ts` 补合法输入和非法输入（见 §5）。
5. **mock**　在 `mock/handlers.ts` 补默认实现，或在场景中覆盖。缺省行为按桥接类型区分，见第 7 节。
6. **调用方**：通过 `<域>Api.成员` 使用。
7. **检查**：`pnpm check:ipc-channels` 以契约为准，下列情况都会失败：
   - 契约里的 invoke / send 没有在 main 注册，或 event 没有由 main 发送；
   - main 注册或发送了契约之外的 channel，或方向与类别不符；
   - 常量表里有契约没用到的 channel；
   - preload 不按契约生成，或绕过契约直接引用 channel；
   - main 在 `ipc/registry.ts` 之外直接调用 `ipcMain.handle / handleOnce / on / once`（绕过 `assertTrustedSender` 与 guard）。

   另外跑 `pnpm --filter @actspace/desktop typecheck` 和 `pnpm --filter @actspace/desktop test`。

不要在 preload 里加方法、做投影或写业务判断。需要转换返回值时，放在 `renderer/api/<域>.ts` 里，参考 `api/sessions.ts` 的投影函数。

新能力涉及打开外部链接、新开窗口或工作区路径时，还要遵守 [SECURITY](../../SECURITY.md) 的「外部打开白名单」「导航防护」「工作区访问入口」。

## 5. Guard 约定

- 注册器的处理顺序：sender 校验（`assertTrustedSender`）→ guard → middleware → handler。
  - 非信任 sender 发来的 invoke 被拒，guard 和 handler 都不执行；
  - send 成员遇到非信任 sender 时静默忽略。
- guard 只检查类型和形状，不做业务判断。可选字段放行 `null`，因为 handler 统一用 `??` 兜底。字段规则用 `"string"` / `"string?"` / `"boolean"` / `"number"` / `"record"` / `"string[]"` / `"array"` 这类标签，枚举和嵌套用 `oneOf(...)`、`nested(...)`、`listOf(...)`、`optional(...)`、`nullable(...)` 组合；联合类型（按 `kind` / `op` / `decision` 分支）先校验判别字段再按分支 `check`。
- handler 会把入参整体 spread 进持久化数据时（如 `quickOpen.updateShortcut`），guard 还要拒绝未知键。
- 无入参通道登记 `NO_INPUT`：只接受 `undefined`，renderer 夹带 payload 会被拒。
- guard 拒绝时抛 `IpcInputError`，消息格式为「原因 (channel)」，例如 `Invalid session artifact (runtime-v2:fixed-renderer:read-session-artifact)`。
- handler 抛出非 Error 值时，注册器把它包成 Error，因为 Electron 只能序列化 Error。Error 原样透传，不改原有文案。
- guard 按 channel 查表，与在哪个文件注册无关，所以迁移注册位置不会漏掉 guard。`ipc.handle()` 查不到 guard 时直接抛 `Missing IPC input guard for <channel>`，不注册 handler。`apps/desktop/src/main/test/ipc-guards.test.ts` 断言两件事：`IPC_INPUT_GUARDS` 的 channel 集合等于契约里全部 invoke 的 channel；用例表的 channel 集合等于 `IPC_INPUT_GUARDS`。

## 6. 启动与 mock 注入

- `main.tsx` 先调用 `ensureBridge()`（`bridge-bootstrap.ts`）：
  - preload 已暴露 bridge → `electron`；
  - 开发模式（`import.meta.env.DEV`）→ 动态 import `mock/install-mock-bridge`，按 `?mock=<场景>` 注入，返回 `mock`；生产构建不包含 mock 代码；
  - 其余情况 → `missing`，渲染「无法连接桌面服务 / Desktop bridge missing」致命页，不渲染 App。
- Windows 注册完 IPC 后就创建主窗口。连接期间 `index.html` 的 `role="status"` 显示「正在启动 ActSpace…」。`main.tsx` 通过 `appApi.getBootstrapState()` 等待本机服务首次连接结束，再把结果传给 App 并加载会话。连接失败仍挂载原有恢复界面，关闭启动中的窗口仍走正常退出。
- App 没有 mock 分支：浏览器里跑的是同一套 App 代码，只是 bridge 换成了 mock。

## 6.1 侧边对话 IPC

- `sessions.openSideChat({ parentSessionId })` → `{ session, inheritedTurnCount, runningTurnExcluded }`。
- `sessions.listSideChats({ parentSessionId })` → `SessionListItem[]`。
- mock 两者都实现；场景 `?mock=side-chat`：主会话「梳理 runtime 插件加载」3 轮完成、第 4 轮流式并保持运行，下有两个已收起的侧边对话，另有一个普通会话；侧边对话回复以「（侧边对话）」开头。

## 7. Mock bridge 约定

- `createMockBridge({ scenario?, handlers? })` 用同一个 `buildBridge(desktopBridgeContract, …)` 生成 bridge，只是把 transport 换成内存实现：
  - `invoke`（含 `invokeWithDefault`）缺少处理器才会拒绝，错误为 `Mock bridge does not implement 域.成员`。
  - `event` 优先使用覆盖处理器，否则订阅本地总线。`clock.emit("hostsChanged", hosts)` 可推送，取消函数会移除监听。
  - `send` 有处理器就调用，没有时无操作。
  - `local` 在 mock 中有包装函数，转发给可选处理器。单独使用 `buildBridge` 时仍须提供本地实现。
- 处理器合并顺序为默认实现（`mock/handlers.ts`）、场景覆盖、调用方覆盖，后一层优先。
- 数据放在 `mock-db.ts` 的内存表。会话按消息列表保存，读取时投影成和 Electron 同形的 `RuntimeDesktopSessionProjection` / `Observation`；远端会话 id 与 main 的 `remoteSessionKey` 同格式。
- `MockClock` 提供 `db`、`bridge`（合并覆盖后的 bridge，一个 handler 需要调另一个成员时经它调用）、`emit`、`schedule`。`dispose()` 清理计时器和订阅。
- **场景**（`mock/scenarios/`）：
  - 场景只写种子数据，必要时覆盖少量 handler，例如流式场景在首次 `getPage` 时开始回放；
  - 固定种子便于截图。侧栏、子 Agent、Space 等场景还会读取当前时间，复现时注明进入时机和推送设置。
  - 新增场景：加进 `MockScenario` 类型和 `MOCK_SCENARIOS`，在场景文件顶部写一行说明它覆盖什么，并同步更新[前端验证约定](../../FRONTEND_VERIFICATION.md)的场景表；
  - mock 不是产品状态的证明：真实文件系统、持久化、远端 Host、模型调用只能在 Electron 下验证。

## 8. 测试约定

- 环境按文件扩展名分（`apps/desktop/vitest.config.ts`）：
  - `.test.tsx` 跑在 jsdom 里。
  - `.test.ts` 默认跑在 node 里：不起 jsdom，没有 `document`、`window`、`localStorage`，也没有 mock bridge。
  - `.test.ts` 要用 DOM（`renderHook`、`document`、`localStorage`）或 mock bridge 时，在文件第一行写 `// @vitest-environment jsdom`，这个文件就和 `.test.tsx` 一样。新写的 `.test.ts` 报 `document is not defined`、`window is not defined`、`overrideBridge() called before setupBridge()` 时加这一行。
  - 在 node 里能通过、但被测代码按 `typeof window` 分了支的，也加这一行，让它走浏览器里走的那一支（`test/mock-bridge.test.ts` 就是这样）。
  - 配置按这行注释把这些 `.test.ts` 和 `.test.tsx` 放进同一个 project（`renderer`），其余的 `.test.ts` 在 `renderer-logic`。Vitest 和配置都是在整个文件里找 `@vitest-environment <环境>` 这串字，不只看第一行：跑在 node 里的 `.test.ts`，用例名和普通注释里都不要写出这串字。
- 要 DOM 的测试（`renderer` 这个 project）跑在 Vitest 的 vmForks 池里：一个 worker 进程接着跑多个测试文件，每个文件一个新的 vm 上下文，全局对象就是 jsdom 的 window。这样 React 和 jsdom 不用每个文件重新加载，桌面端测试一遍从约 227 秒降到约 133 秒。跑在 node 里的 `.test.ts` 还是每个文件一个进程。写要 DOM 的用例时，有三处和「每个文件一个进程」不一样：
  - **上下文外面来的对象不是同一份 `Error`、`Array`、`Date`**。`structuredClone` 的结果、Node 内置模块给的东西（`node:fs` 抛的错误、返回的 Promise）都是。对它们 `instanceof` 不成立，`toBeInstanceOf(Error)`、`toThrow(Error)`、`toStrictEqual` 会失败；`toStrictEqual` 的报错是「expected Object{…} to strictly equal {…}」，两边看着一样。比内容用 `toEqual`，判断数组用 `Array.isArray`，判断错误看 `code`、`name` 或写 `toThrow(/文字/)`。mock bridge 里模型连接的数据经过 `structuredClone`（`mock/model-connections-fixture.ts`），对它们同样用 `toEqual`。
  - **`setTimeout`、`setInterval` 是 jsdom 的**，返回的是数字，不是 Node 的计时器对象。要测 Node 计时器本身的行为，从 `node:timers` 导入（`test/pending-timeouts.test.tsx`）。`setImmediate` 还是 Node 的。
  - **同一个 worker 里先后跑的文件共用 `process` 和 Node 的内置模块对象**。改了 `process.env`、加了 `process.on` 的监听、换了当前目录、给 `node:fs` 这类模块的方法打了桩，要在用例结束时还原（`vi.unstubAllEnvs()`、`mockRestore()`），否则同一个 worker 里排在后面的文件会看到。`globalThis`、`window`、`document`、源码模块、`node_modules` 里的包，每个文件都是新的一份。
  - 怀疑是这几处的问题，或者怀疑文件之间互相影响时，命令行加 `--pool=forks` 回到每个文件一个进程再跑一遍：`pnpm exec vitest run <文件> --pool=forks`。
- setup 分两个文件。`test/setup.ts` 两种环境都加载，只接报错守卫和计时器清理；有 DOM 时它再加载 `test/setup-dom.ts`：jest-dom 的断言、给 `render` 包的 `TooltipProvider`、默认 mock bridge、jsdom 缺的几个接口。和 DOM 有关的准备都写进 `setup-dom.ts`，不要写回 `setup.ts`：纯逻辑的测试文件不该为它们花时间。
- `test/setup-dom.ts` 在每个用例前装一个默认 mock bridge，用例后 `resetBridge()`。
- 每个测试文件跑完时，`test/setup.ts` 取消经 `setTimeout` 排下、还没触发的计时器（`test/helpers/pending-timeouts.ts`）。jsdom 环境拆掉之后才触发的计时器会抛 `window is not defined`，别的文件还在跑的话整次运行算失败。用例不用为了等组件漏清的计时器而多等；`setInterval` 和动画帧不在这里管，组件卸载时自己取消。
- 用例里用 `setupBridge(overrides, scenario?)` 替换 bridge：
  - `overrides` 的键是契约路径，如 `{ "sessions.list": async () => [...], "events.hostsChanged": () => () => {} }`；
  - 参数类型按契约推断；
  - 值必须是函数，`undefined` 会直接报错，不要用 `undefined` 模拟「成员缺失」，因为 bridge 不存在缺失成员。
- 渲染后再换实现，用 `overrideBridge(overrides)`。已建立的事件订阅不受影响。
- 推事件、读写内存表，用 `setupBridge` 返回的 `emit` 和 `db`。
  - `emit` 时没有订阅者，事件直接丢掉，不报错。
  - 订阅写在 effect 里、界面又是读完数据才挂上的（不在 `render()` 的那一次提交里）：`findBy*` 等到它的元素时，effect 可能还没跑，这时推的事件没有人收，后面的等待等满超时才失败。推之前先等一个说明这个 effect 已经跑过的标志，通常是同一个 effect 里的那次 bridge 调用：`await waitFor(() => expect(watch).toHaveBeenCalledWith(true))`（`test/resource-usage-section.test.tsx` 里的 `sampleSubscribed`）。原理和复现办法见[学习文档](../../learnings/2026-12/element-appeared-before-its-effects-ran.md)。
- 不要直接给 `window.actspace` 赋值或 `delete`。只有 `test/main-bridge-install.test.ts` 模拟 preload 注入时例外。

### 没预期到的 `console.error` 算失败

`test/setup.ts` 接了 `test/helpers/console-error-guard.ts`（node 和 jsdom 里都接）：用例里没被接住的 `console.error` 会让这个用例失败，失败信息列出每种报错的第一行和次数。React 的警告、渲染时抛出的错误、产品代码打的错误日志都算；`console.warn` 不管。

- **测的就是这条报错**：用 `vi.spyOn(console, "error").mockImplementation(() => {})` 接住，再用 `toHaveBeenCalledExactlyOnceWith(...)` 断言内容和次数，这样别的报错不会被一起吞掉。渲染时会抛错的用例另加 `window.addEventListener("error", (event) => event.preventDefault())`，用完移除；不加的话 jsdom 会把它当未捕获异常再打一遍。
- **「not wrapped in act」**：有状态更新落在了 act 之外。mock bridge 的调用是异步的，挂载时读数据的组件要等 `render()` 返回之后才收到结果。按下表改用例，不要关掉 act 检查。
- **用例结束时还在路上的更新也算**：用例跑完、界面卸载之前，`test/setup-dom.ts` 先让出一千次微任务。由 Promise 串起来的更新（bridge 读取的结果、Radix 弹层算出的位置）这时落在还挂着的界面上，按「not wrapped in act」报出来。不先等的话，它们落在卸载之后，什么也不报；卸载的时机一变（升级 React、Radix、Vitest），这些用例就会成片翻红。只让出微任务，所以计时器、`requestAnimationFrame`、懒加载组件的结果不在这项检查里：等它们要等真实时间，等得到等不到随机器快慢变。

| 情况 | 写法 |
| --- | --- |
| 渲染后直接断言的同步用例 | 用例改成 `async`，渲染后加 `await act(async () => {});`，等挂载时发出的读取回来 |
| 用例结束时还有读取没回来 | 在末尾等它：`await act(async () => {});`，或用 `findBy*` 等到界面上的结果 |
| 打开 Radix 弹层（浮层、菜单、右键菜单、提示）后直接断言或结束 | 打开后加 `await act(async () => {});`。弹层的位置是打开之后异步算出来的。聚焦一个带提示的按钮也会打开提示：`fireEvent.focus(…)` 之后同样加这一句，`act(() => element.focus())` 写成 `await act(async () => element.focus())` |
| 直接调 `element.focus()` / `blur()`，或直接调会更新界面的函数、模块级 store | 包进 `act(() => …)`；函数是异步的写 `await act(() => …)` |
| `act(() => …)` 里触发了一串异步更新，后面用 `vi.waitFor` 等 | 改成 `await act(async () => …)` 再直接断言。`vi.waitFor` 等待期间的更新照样报；RTL 的 `waitFor`、`findBy*` 和 user-event 等待期间不报 |
| 测试 helper 里派发原生事件 | 用 `fireEvent(target, event)`，不用 `target.dispatchEvent(event)` |
| 给 DOM 方法打的桩（例如 `scrollTo`）里派发事件 | 反过来：用 `dispatchEvent`，不用 `fireEvent`。组件会在 React 提交阶段调到桩，这时再进一层 act，外层 act 的队列会被清掉，同一次提交里后面的更新就落在 act 之外 |
| `afterEach` 里复位模块级 store | 先 `cleanup()` 再复位。界面还挂着时复位，订阅它的组件会在 act 之外更新，有的还会把数据写回去或重新读一遍 |

`await act(async () => {})` 等得到的是由 Promise 串起来的更新。计时器、`requestAnimationFrame`、懒加载组件的结果，用 `findBy*` / `waitFor` 等界面上的变化。

### 按名字查元素：名字由相邻的几个元素拼成时

`getByRole("button", { name })` 比的是可访问名称。名字取自按钮里的文字；文字分在相邻的几个元素里时（`<span>Ran</span><span>pwd</span>`），元素之间有没有空格由布局决定：

| 按钮里的结构 | Chrome 里的名字 | 用例里（jsdom 27）算出来的 |
| --- | --- | --- |
| 两段是 flex、grid 的子项 | `Ran pwd` | `Ranpwd` |
| 两段是同一行里相邻的行内元素，比如 `工具调用<b>8</b>` | `工具调用8` | `工具调用8` |
| 两段之间有真实的空白文本，或者名字来自 `aria-label` | `Ran pwd` | `Ran pwd` |

用例不加载样式表，jsdom 也不会因为父元素是 flex、grid 就改子项的 `display`，所以第一行对不上（2026-12 升级 jsdom 时，7 处这样的断言里有 6 处是这一种）。升级之前用的 jsdom 26 正好相反：相邻的元素之间一律有空格，第二行对不上。

- 断言里，元素和元素之间写 `\s*`，不写死空格：`{ name: /^Ran\s*pwd$/ }`。各段文字和先后顺序照样查。
- 同一段文字里的空格、`aria-label` 里的空格照常写。
- 要知道真实的名字，在浏览器里看：`?mock=<场景>` 打开后，用开发者工具的 Accessibility 面板。
