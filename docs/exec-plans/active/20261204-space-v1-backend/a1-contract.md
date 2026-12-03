# A1 契约和骨架（分工计划，Opus，批 1）

设计：[V1-01](../../../design-docs/多智能体协作/agent-space-V1-01-总览.md) 第 5 节，V1-02 第 2、3 节，V1-03 第 2、3、5 节，V1-04 第 3、6 节，V1-05 第 2、6 节，V1-06 第 3–6 节，[接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 2–4 节。调查：research/r8（全篇）、r6 第 1、2 节。

## 做什么

把所有跨包的东西一次做完：类型、服务接口、主目录路径、新包骨架、登记和依赖。做完以后仓库行为不变：新服务能装载，方法要么能用（纯存取），要么抛「还没实现」的明确错误。批 2 以后的包只往自己包里填实现。

1. **共用类型和服务接口**，放 `packages/util/shared/src/`（浏览器也能用，第二版走 Host 协议时不重写）：
   - 名册：`AgentRecord`（V1-02 第 2 节的字段，含 `scope: "global" | { space: string } | { session: string }`、`model`、`avatar`、`origin`、`promotedAt`）；`RosterService` 接口（list、get、create、update、promote、delete、按会话查 Agent、局部 Agent 随 Space 或会话删除）。
   - Space：`SpaceRecord`、`SpaceMember`（含 `location: "local"`，为第二版留）、`SpaceRole`、`SpaceStatus`（active、archived）、`MemberStatus`（接口清单第 4 节七种）；`SpaceService` 接口（接口清单第 2 节 spaces 组对应的方法、`deliver`、消息流水分页、库文件列表、观察变化的订阅）。
   - 消息：`SpaceMessageKind`（agent、result、external、reply）、消息流水索引行 `SpaceMessageIndexEntry`、结果通知的结局（done、failed、step-limit、approval-wait、stopped、interrupted）。
   - 看板：`BoardTask`、`BoardNotice`、`BoardChange`、`SpaceBoardService` 接口（读、加任务、改任务、发通知、撤回、当前有效通知文字和版本号），带权限检查失败的错误类型。
   - 订阅：`SubscriptionRecord`、`SourceAccount`（密钥只进不出：读回来只有 `hasSecret`）、`ExternalEvent`、`SourceDefinition`（kind、显示名、`configSchema`、是否支持回复）、`SourcePlugin`（`kind`、`configSchema`、`start(host, signal)`、`send?`、`test?`）、`SourceHost`（`receive(event) → "stored" | "duplicate" | "filtered"`、`state`、`report`）、`SubscriptionService` 接口（接口清单第 2 节 subscriptions 组 + 来源登记）、`SubscriptionProposal`。
   - 服务 id 常量和 `serviceKey`/`serviceView`（照 `ACTSPACE_SERVICE_IDS` 的写法），视图在 `core/runtime/src/startup/service-views.ts` 加对照行。
   - 会话：README 共同契约第 2、3、4 条的类型（`SessionSpaceRef`、`ownerAgentId`）。只定类型，写入和读取由 S 做。
2. **主目录**：`packages/util/shared/src/home-layout.ts` 的 `HOME_LAYOUT` 加 `agents`、`spaces`；同步 `docs/` 里主目录布局的说明（`check:home-layout` 会查）。
3. **通用追加存储**：从 `packages/harness-evolution/harness-control/src/selection-store.ts` 抽出 `AppendOnlyJsonl<T>`（顺序号、校验、串行写、尾行恢复、内存里的当前状态由调用方折叠），放在一个合适的库包里（建议 `packages/util/` 下已有的库或新建库包，依赖方向按 r8 第 1.6 节）。`SelectionStore` 改成用它，行为和测试不变。
4. **新包骨架**（r8 第 1.2–1.5 节的全部登记）：
   - `packages/space/{roster, space, space-board, tool-space}`、`packages/im/{subscription, im-feishu, im-schedule, im-github, im-email, im-webhook}`。
   - 每个插件包：`package.json`、`tsconfig*.json`、`src/manifest.ts`（中文 display）、`src/plugin.ts`（提供服务，方法先抛「还没实现：<方法名>」）、`lifecycle.test.ts`（装两份互不影响，README 小决定第 5 条）、空的 `src/texts.ts`。
   - 全局服务 `loaders: host`；`tool-space` 是 `loaders: harness`，manifest 声明它要的服务。五种来源由订阅模块经来源登记接口取用，订阅模块不依赖来源的实现包。
   - `plugin-catalog.ts` 加行、`core/runtime/package.json` 加依赖、`source-registry.mjs` 两张表、`packages/space/README.md`、`packages/im/README.md`、`packages/README.md` 能力表。
   - 新依赖写进对应包的 `package.json`（版本按 r9）：`im-feishu` 加 `@larksuiteoapi/node-sdk`；`im-email` 加 `imapflow`、`nodemailer`；`im-schedule` 加 `croner`。**不运行 `pnpm install`**，报告里列出来，主会话装。
5. **接线**：服务通过 Cordis 插件提供，Host 服务需要转进 Harness 的加进 `DEFAULT_HARNESS_SHARED_SERVICES` 和 `manifests.ts` 的 injects（照后台任务，r8 第 2 节）。`tool-space` 只在带 `space` 文件头的会话里起作用：骨架里先写好这个判断和测试（没有 `space` 字段时不加工具、不加提示）。

## 分两步交付

1. **先交接口**：第 1 条的类型和服务接口、第 2 条。写完停下，在报告里列出全部类型名和方法签名，告诉主会话，等主会话回复再做其余的。
2. **再做第 3–5 条**和装载测试。

## 能改的文件

- `packages/util/shared/src/` 下新增的类型文件和 `index.ts` 的导出、`home-layout.ts`。
- `packages/space/**`、`packages/im/**`（只建骨架）。
- 追加存储所在的库包；`packages/harness-evolution/harness-control/src/selection-store.ts` 及其测试。
- `packages/core/runtime/src/plugin-catalog.ts`、`packages/core/runtime/package.json`、`packages/core/runtime/src/manifests.ts`、`packages/core/runtime/src/harness/default-harness.ts`、`packages/core/runtime/src/startup/service-views.ts`。
- `scripts/contract-matrix/source-registry.mjs`、`scripts/check-package-cutover.mjs`（只在需要时加例外）。
- `packages/README.md`、主目录布局说明文档。

不能改：`managed-runs.ts`、`harness-control/src/service.ts`（A2）；`session-*`、`application.ts`（S）；`agent-service`、`run-manager.ts`（C）。

## 不做

- 任何服务的真正实现（D1、E、F、G、H 做）。
- 会话归属的读写（S）。
- 界面接口（前端计划）。

## 验证

```sh
pnpm --filter @actspace/shared test
pnpm --filter @actspace/harness-control test
pnpm --filter "./packages/space/*" test
pnpm --filter "./packages/im/*" test
pnpm check:packages        # 需要主会话先装依赖、重新生成；跑不了时写进报告
pnpm check:plugin-catalog
pnpm check:home-layout
pnpm check:service-access
pnpm --filter @actspace/runtime test
```

期望：全部通过；装载测试里新服务都能取到；只有底座时 `runtime` 的测试结果和改动前一样。
