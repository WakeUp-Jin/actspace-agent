# Harness 条目要的 Host 数据走 Host port，不走 import

把一段「只有 Host 知道」的数据（插件目录、组合结果、全局配置）交给默认 Harness 里的一个条目时，第一反应往往是在那个条目文件里 `import` 对应模块。这在 `tsc`、单测里都没问题，却会在默认 Harness 打包时被 `packages/core/runtime/scripts/build-default-harness.mjs` 的外部 import 白名单拒绝，错误只在装配测试或启动时以 `Unapproved external import <包名> in <条目>.js` 出现。结论：Harness 条目需要的 Host 数据一律由 Host 算好、放进它已经注入的 Host port（如 `actspace.host.agent`），条目只读端口字段。

关联：`docs/histories/2026-11/20261109-1400-harness-plugin-decoupling-p1.md`。

## 为什么会这样

默认 Harness 不是普通的包依赖：`packages/core/runtime/src/harness/*.ts` 里标为会话插件的条目会被打成一组固定 ESM 文件，运行时在隔离的 Cordis 树里加载。打包脚本只允许条目 import 一小撮已批准的外部包，目的就是让 Harness 的依赖面可审计、可被自进化替换。条目一旦 import 了 Host 侧模块（例子是 `main-agent-form.ts` → `plugin-catalog.ts` → 全部插件 manifest），整个 Host 依赖图都被拖进 bundle，白名单检查会在第一个未批准的包上失败。

失败的位置离根因很远：`tsc --noEmit` 过，`vitest` 跑源码也过，只有走到 `prepareDefaultHarnessArtifact` 的测试或真实启动才报错，而且报的是依赖链末端的包名（这次是 `@actspace/session-journal/manifest`），不是你新加的那行 import。

## 稳定的做法

1. 先问「这份数据属于谁」。插件目录、组合摘要、Host 能力上限都属于 Host；Harness 条目只是消费者。
2. 在 `AgentRuntimeHostPort` 或条目已注入的 Host 端口上传入所需数据。以 `agentForm` 为例，[启动代码](../../../packages/core/runtime/src/startup/boot.ts)用 `agentFormFor(disabledHarnessEntries)` 按本次启用的静态和动态工具插件生成形态。用全目录常量会重新引入已禁用成员。
3. 条目里只读端口：`host.agentForm`，缺失时直接抛错（fail closed），不要在 Harness 里补一个默认值把 Host 的职责接过来。
4. 测试里直接提供 `actspace.host.agent` 的用例（`default-harness.test.ts`、`evolution.test.ts`）要跟着补字段；走 `boot.ts` 的用例不用改。

## 反方向也成立：port 里放数据，不放实现

P4（同一计划）发现了镜像问题：文件 / Shell 工具的 Host port 原本是 `createPorts(workspaceRoot) => ToolPorts`，Host 把整套 Node 实现工厂塞进端口。打包、白名单都过，但 Harness 替换 `tool-fs-read` 只换到了注册壳——读写逻辑在 `agent-host` 里，根本不在插件产物里，自进化等于改不动。改法是端口只携带「能力授予」（根目录、artifact 解析器、强制结束钩子），实现由插件 `import` 自己包内的 `node-ports.ts`，随产物一起打包。判断口诀：Host 经端口给的东西应当是 Harness 自己算不出来的事实（路径、凭据、宿主回调），凡是能跟插件一起打包的代码都不该从端口进来。授予类型放 Host 与插件共同依赖的契约层（`tool-runtime`），否则 Host 为了 import 类型又得依赖具体工具包。

## 自检

- 在 `packages/core/runtime/src/harness/` 下新增 import 后，跑一次 `pnpm --filter @actspace/runtime build`，再跑 `pnpm --filter @actspace/runtime test`；只跑源码测试看不出问题。
- `rg "from \"\.\./" packages/core/runtime/src/harness/*-plugin.ts`：条目向上引用 `../` 的模块时，逐个确认那条链没有把 Host 侧模块拖进来。
