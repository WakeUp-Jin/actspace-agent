## [2026-12-19 21:40] | Task: 飞书 SDK 和邮件收发库改成用到时再加载

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 维护审计的后续项之一：飞书 SDK 和邮件改成用到时再加载，Host 启动少加载约 9 MB。

### 🛠 Changes Overview

**Scope:** `packages/im/im-feishu`、`packages/im/im-email`、`scripts/startup-budget.json`、`scripts/perf-guards.json`、`packages/core/runtime/src/harness/shared-modules.generated.ts`、`docs/exec-plans/perf-backlog.md`

**Key Actions:**

- **[飞书]**: `service.ts` 顶部对 `@larksuiteoapi/node-sdk` 的导入改成只导入类型。SDK 在第一次要连飞书时 `import()`：建立长连接、测试连接、读群列表、发回复。缺凭据这类不用联网的回答不加载。
- **[邮件]**: `imapflow`、`nodemailer` 同样处理，在默认的 `imap`、`smtp` 工厂里 `import()`。`EmailDependencies` 的两个工厂可以返回 Promise，测试里注入的同步桩不用改。
- **[加载变成异步之后补的两处]**: 飞书的 `start()` 等 SDK 加载时可能已经被 `close()`，加载完再开长连接就没有人关了，所以加载完先看有没有关过。邮件的 `connect()` 同理，加载期间被取消就直接返回。
- **[守卫]**: 两个包各加一条测试，数第三方库的模块被求值了几次。启动预算收紧，68 个包从 `host.externalPackages` 里去掉。两样都登记进 `scripts/perf-guards.json`。
- **[顺带]**: `shared-modules.generated.ts` 重新生成，改了一行和这次无关的 `from`（见下）。

### 🧠 Design Intent (Why)

这两组库加起来约 9.4 MB 代码、69 个包，占 Host 启动时加载的第三方代码的一半，但只有配置了飞书或邮箱的用户用得到。

守卫放了两层。包里的测试跑得快，改这两个文件的人马上能看到；它用 `vi.mock` 的工厂数求值次数，静态导入会在 `service.ts` 加载时就求值，次数不是 0。启动预算量的是真实的 Host：以后别的文件把这些库静态导入进启动路径，包里的测试看不到，预算测试会报多了哪个包。

性能清单里记着要确认自写插件那边的用法。这三个库在共享模块名单里，自写插件可以导入它们，也可以复制这两个内置插件来改。生成名单的脚本和插件构建的导入检查都认字面量的 `import()`，所以名单没有变，复制出来的副本也能构建、能启动。

### 验证

- `pnpm --filter @actspace/im-feishu --filter @actspace/im-email --filter @actspace/subscription test`：23、21、73 条通过。两条新测试在旧的 `service.ts` 上都失败（求值次数是 1）。
- 真实 Host 上走了一遍（脚本在 VM 的临时目录，不进仓库）：启动后三个库都没加载；`subscriptions.test` 用空白名单，不加载；用一个连不上的地址，返回「邮箱验证失败」，`imapflow`、`nodemailer` 已加载；`subscriptions.routeTargets` 用假的飞书凭据，返回「读取群列表失败」，SDK 已加载。
- `node --test --test-name-pattern="^im-(feishu|email): " scripts/test/host-roundtrip-process.test.mjs`：两个内置插件复制成自写插件、构建、重启后生效，2 条通过。
- `node --test scripts/test/plugin-sources.test.mjs scripts/test/plugin-catalog.test.mjs scripts/test/startup-budget.test.mjs`：20 条通过。
- `node --test scripts/test/service-domains.test.mjs`（里面的邮件用例用构建产物）：50 条通过。
- `node scripts/check-startup-budget.mjs --host`、`pnpm check:perf-guards`、`pnpm check:test-suite`、`pnpm check:packages`、`pnpm check:docs`、`pnpm lint`、两个包的 `typecheck` 通过。
- 新旧代码在同一台机器上各启动 7 次取中位数：

  | | 旧 | 新 |
  |---|---|---|
  | 就绪前加载的模块 | 1,323 | 1,027 |
  | 第三方代码 | 19,020 KB（79 个包） | 9,560 KB（11 个包） |
  | 启动到就绪 | 2.75 秒 | 2.55 秒 |
  | 就绪时常驻内存 | 约 310 MB | 约 273 MB |

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有真实的飞书应用和邮箱，长连接收消息、真实收信发信没有跑。上面真实 Host 上的两次调用都停在「凭据不对 / 连不上」。
- **未验证**：配置了飞书或邮箱的 Host，这些库在账号开始连接时加载，启动总时间不会变短。这种情况没有量。
- **遗留**：启动时剩下的第三方代码 9.3 MB 里 8.7 MB 是 TypeScript 编译器（性能清单 S1，待定）。
- **顺带发现**：`pnpm check:packages` 在 `main` 上是失败的。`760a8448` 给 `sandbox-appcontainer` 加了一处导入，共享模块名单里那一项的 `from` 没有重新生成。两个 `from` 解析到同一个文件，运行时没有区别，这次顺手重新生成了。根本原因是 `check:packages` 没有接进 CI，也不在 `pnpm test:scripts` 里，只靠提交前手动跑。

### 📁 Files Modified

- `packages/im/im-feishu/src/service.ts`
- `packages/im/im-feishu/src/test/lazy-sdk.test.ts`
- `packages/im/im-feishu/README.md`
- `packages/im/im-email/src/service.ts`
- `packages/im/im-email/src/test/lazy-libraries.test.ts`
- `packages/im/im-email/README.md`
- `packages/core/runtime/src/harness/shared-modules.generated.ts`
- `scripts/startup-budget.json`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
