# ActSpace v2 包结构与真实插件包规范

本文回答两件事：源码按什么分组，以及“插件”怎样成为可装载、可诊断、可卸载的独立包，而不是一个大包里的内部目录。

## 1. 决策摘要

1. `vendor/` 不进入 ActSpace v2。Cordis 使用精确锁定的 DSH 发布包；只有未来明确维护 fork 时才允许引入 `vendor/`。
2. 不建立承载所有源码的顶层 `harness/` 或 `plugins/` 总目录。插件是 Runtime ABI 中的身份、manifest、behavior entry、codec entry 和生命周期，不是文件夹名称。
3. `packages/` 是两级结构 `packages/<能力>/<包>`，目录名即包名去掉 `@actspace/`。具体能力插件按领域放置，例如 `packages/fs/tool-fs-read`、`packages/browser/tool-browser`。
4. 每个可装载、可替换或可独立验证的领域包都有自己的 package boundary 和 Cordis Plugin Entry。Session、LLM、Prompt、Agent Loop 不是“插件之外的特殊代码”，而是默认 Profile 中的核心语义插件。
5. Browser Bridge 是独立的 Go + Chrome Extension Host capability，顶层目录使用 `browser-bridge/`。它不是同进程 TypeScript 插件，也不是安全沙箱。
6. 可运行、打包或部署的产品入口统一进入 `apps/desktop`、`apps/cli`、`apps/web`、`apps/site`。`packages/` 只保留可复用库、领域包、Plugin ABI package 和共享契约，不得反向依赖 `apps/`。

目录分组与运行时插件身份是两套正交分类。“一切皆插件”指核心语义和具体能力都通过统一生命周期进入 Runtime，不要求源码都位于 `plugins/` 目录。

## 3. 当前目录来源

顶层结构看[仓库架构](../../ARCHITECTURE.md)，包目录和依赖方向看[包地图](../../../packages/README.md)。哪些包是插件、哪些是库，由[插件清单](../../../packages/core/runtime/src/plugin-catalog.ts)决定。声明的审计视图是[契约矩阵](agent-contract-matrix.generated.md)，覆盖限制见[矩阵生成说明](agent-spec-contract-matrix-generation.md)。

## 4. 什么是一个真实插件包

每个需要被 Loader 装载的包必须是独立 workspace package，而不是 `@actspace/runtime` 内部的一个目录。它至少拥有：

```text
packages/<domain>/<package>/
├── package.json                  # 独立版本、exports、依赖和 plugin metadata
└── src/
    ├── manifest.ts               # JSON-safe Static Manifest
    ├── plugin.ts                 # Behavior Entry，只有 activation 时产生副作用
    ├── codec.ts                  # 需要 durable event 时提供纯 Codec Entry
    ├── index.ts                  # 领域公共 API，不暴露裸 Cordis Context
    └── test/
        └── lifecycle.test.ts     # 生命周期测试
```

四个入口的职责不能合并：

| 入口 | 作用 | 约束 |
|---|---|---|
| Static Manifest | 身份、版本、runtime contract、Host/frontend requirements、Entry 与 codec 声明 | 不执行行为代码，不包含 secret 或函数 |
| Codec Entry | Session event schema、criticality、decode、project、migration | 纯函数，不启动资源，不注册行为 Service |
| Behavior Entry | 注册 Service、Tool、Prompt、LLM、Agent 或其他贡献 | 只能在 activation Effect 中获取资源和注册贡献 |
| Public API | 供其他领域包消费稳定契约 | 不导出 Fiber、Context、插件私有对象 |

核心语义包、适配库和具体能力包的装配方式各不相同，例如：

- `packages/session/session-journal` 是 required core plugin；
- `packages/llm/llm-pi-ai` 是由调用方构造适配器的库，列在 `PLUGIN_PACKAGES_OUTSIDE_DEFAULT`，默认组合不加载它的插件入口。
- `packages/browser/tool-browser` 是 optional capability plugin；
- `browser-bridge/` 是由 Browser Tools Provider 管理的外部 Host capability，不是第二套 Loader。

新增插件的步骤见[包地图](../../../packages/README.md)第 4 节。

## 5. 依赖边界

```mermaid
flowchart LR
    D["apps/desktop"] -->|Host 协议| AH["packages/host/agent-host"]
    W["apps/web"] -->|Host 协议| AH
    C["apps/cli"] --> HL["packages/host/headless"]
    S["apps/site"] --> PUBLIC["公开 docs / roadmap / release notes"]
    C -->|host| AH
    AH --> AS["packages/core/agent-service"]
    HL --> AS
    R["packages/core/runtime"] --> AS
    R --> B["boot / bundle / composition / diagnostics"]
    B --> CA["cordis-adapter"]
    R --> CORE["core / session / llm / context / prompt / tools / subagent"]
    CORE --> PLUG["domain plugin packages"]
    PLUG --> CAP["Host capability ceiling"]
    CAP --> BB["browser-bridge"]
    D --> SH["packages/util/shared + packages/client/client"]
```

约束如下：

- 上游 Cordis 类型与实现经 `cordis-adapter` 收口；领域 Behavior 可以消费其公开 `CordisContext` 类型，不能绕过包 exports deep import 上游内部文件。
- Agent 领域包依赖 ActSpace 自有契约，不依赖 DSH Agent Core 包。
- 具体工具包依赖 `@actspace/tool-runtime`（`packages/core/tool-runtime`），不访问 renderer。拥有持久领域状态的工具（如 Todo）可通过 Session 公共契约追加自己的 codec 事件；通用工具执行终态仍由 Runtime/Loop 提交。
- `agent-host` 和 `headless` 消费 `agent-service` 与领域包的公开 exports。Electron 主进程负责启动本机服务、转发请求和提供客户端能力。
- `apps/` 可以消费公开 package exports；任何 `packages/` manifest 都不得依赖应用 package，应用之间也不通过 sibling `src/` 耦合。包之间同样只走公开 exports，不通过相对路径读取另一个包的 `src/`。
- `client` 只消费固定 Projection DTO；后端插件不携带 React、CSS、HTML 或 renderer JavaScript，也不能向前端注入代码。产品界面里的“扩展”不等同于后端 Plugin ABI。`frontend.required` 的处理见[插件 Runtime ABI](agent-spec-plugin-runtime-abi.md)第 10 节。
- `browser-bridge` 不进入 pnpm 的 TypeScript Agent package 图；它通过 Host capability 和协议适配接入。

## 6. 包版本与插件版本

包版本和插件身份必须同时存在，但不能互相替代：

- npm/package version 描述发布制品的版本；
- `plugin id` 描述 durable event namespace、Entry identity 和诊断身份；
- `runtimeContract` 描述与 ActSpace Plugin ABI 的兼容范围；
- `event schema version` 描述 durable event 数据版本；
- Cordis version 描述生命周期基础设施版本。

一个 package 可以只提供公共库，不成为可装载插件；一个可装载插件包则必须同时提供 Static Manifest 和 Behavior Entry。不能通过“所有 workspace package 都自动当插件”降低准入边界。

## 7. Package、Plugin、Entry 与 Service 的身份

当前清单由[契约矩阵](agent-contract-matrix.generated.md)从实际声明生成，不维护第二张手工包清单。新增 package / manifest 时同步显式源清单，完整性测试会检查遗漏。

- Package 是 workspace 构建、依赖和公开导出的边界，以 `package.json` 与 `exports` 为准。
- Plugin 是 manifest 中的稳定身份，进入诊断、来源和持久事件命名空间；npm version 不等于插件 ABI。
- Entry 是某次组合中的稳定装载行，供 Bundle/Patch 寻址；同包可以拥有多个 Entry。
- Service 是能力契约；一个包、一个插件、一个 Service 不必一一对应。
- Host 数据和生命周期接口不能依赖默认 Harness 的私有实现；存储业务不能依赖 JSONL 文件布局。

## 8. 服务接口、实现与消费者

三者是职责边界，不要求每个服务额外创建三份包装对象：

- 接口定义调用语义、失败和生命周期约束；调用者依赖接口，不依赖某个 JSONL、SDK 或默认 Loop 实现。
- 提供者通过 Cordis Service / Behavior 发布服务，拥有 listener、timer、进程、注册与 disposer。
- 消费者声明 inject，只读取所需能力；不能通过中央万能容器绕过依赖边界。

当前生产机制是 Static Manifest + Codec discovery + Cordis Loader，没有 `defineServiceProvider` / `defineServiceConsumer` 这类额外框架层。

`ACTSPACE_SERVICE_IDS` / `ACTSPACE_SERVICE_DEFINITIONS`（`packages/composition/cordis-adapter/src/service-contract.ts`）是稳定名称及审计目录，不能据此宣称服务已激活；实际 required-service 校验和 Cordis settlement 才决定就绪。元数据与 manifest 不一致应修正来源，不能把目录当作第二套能力系统。

服务的 TypeScript 类型跟着定义走。类型所属的包把定义和类型绑在一起导出一次，提供方用 `provideService(ctx, 定义, value)` 注册，取用方用 `getService` / `requireService` / `getLeasedService` 取，不按字符串 id 取出后自己断言类型。下层包取上层包注册的服务时不能依赖对方，用只写自己用到的成员的视图（`serviceView`），视图和真实服务对不对得上由 `@actspace/runtime` 的 `src/startup/service-views.ts` 逐行核对。写法见 [cordis-adapter 的 README](../../../packages/composition/cordis-adapter/README.md#按定义取用服务)，`pnpm check:service-access` 拦住旧写法。这只约束类型，服务有没有激活仍然看 required-service 校验和 Cordis settlement。

存储是具体例子：`SessionStorage` 定义 inspect/list/create/open/flush 等语义；JSONL Provider 负责锁、编码、fsync 和物理修复；SessionStore 负责接纳、恢复、fork 和水位；调用方不读取 journal.jsonl 路径。内存 Provider 独立验证接口，不承诺数据库事务和持久性。相关边界见[存储规范](agent-spec-session-core-persistence-separation.md)和[启动链](agent-spec-dsh-plugin-assembly-and-agent-startup.md)。

卸载意味着资源停止并释放，而不只是删掉服务名称。只读观察 emit 不阻塞提交；持久化屏障直接 await 能力方法，不能靠通知完成。
