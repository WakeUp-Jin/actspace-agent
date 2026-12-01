# 服务（`services`）

什么时候读：要把自己的能力作为服务提供给别的插件，或者取别的插件提供的服务时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

源文件：`packages/harness-evolution/plugin-sdk/src/services.ts`。从 `@actspace/plugin-sdk` 引入。

配合的清单声明：提供方在 `contributions.services` 声明服务 id；取用方在 `injects`（必需）或 `optionalInjects`（可选）里写这个 id。

## 函数

### `getService`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/service-access.ts`）。

按定义取服务，没注册时是 `undefined`。「按 id 取出后断言类型」只在这里做一次。

```ts
function getService<TService>(ctx: ServiceReader | undefined, key: ServiceKey<TService>): TService | undefined
```

### `provideService`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/service-access.ts`）。

按定义注册服务。值的类型不满足定义时编译不过，提供方和取用方因此不会各说各话。
视图只描述取用方用到的一部分，不能拿来注册：传视图进来编译不过。

```ts
function provideService<TService>(ctx: ServiceWriter, key: ServiceKey<TService> & { readonly view?: never }, value: NoInfer<TService>): void
```

### `requireService`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/service-access.ts`）。

取必须存在的服务。没注册时报 `<consumer> requires <id>.`，`consumer` 写取用方自己的名字。

```ts
function requireService<TService>(ctx: ServiceReader | undefined, key: ServiceKey<TService>, consumer: string): TService
```

### `defineService`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/service-access.ts`）。

声明一个不在总表里的 id 对应什么类型：Host 交给 Harness 的端口，或者没进总表的服务。
由类型所属的包声明一次并导出，提供方和取用方都用它。

```ts
function serviceKey<TService>(id: string): ServiceKey<TService>
```

## 类型

### `CordisContext`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/cordis-types.ts`）。

```ts
type CordisContext = {
  readonly logger?: { readonly error: (...args: unknown[]) => void };
  readonly root?: CordisContext;
  readonly baseUrl?: string;
  readonly get?: (name: string) => unknown;
  readonly provide?: (name: string, value?: unknown) => unknown;
  readonly plugin?: (plugin: unknown, config?: unknown) => CordisFiberLike;
  readonly extend?: (meta?: Record<PropertyKey, unknown>) => CordisContext;
  readonly on?: (...args: readonly unknown[]) => unknown;
  readonly once?: (...args: readonly unknown[]) => unknown;
  readonly emit?: (...args: readonly unknown[]) => unknown;
  readonly parallel?: (...args: readonly unknown[]) => Promise<void>;
  readonly serial?: (...args: readonly unknown[]) => Promise<unknown>;
  readonly waterfall?: (...args: readonly unknown[]) => unknown;
  readonly events?: CordisEventService;
  readonly effect?: (...args: readonly unknown[]) => unknown;
  readonly fiber?: { readonly dispose: () => Promise<void> | void };
  readonly dispose?: () => Promise<void> | void;
  readonly reflect?: { readonly registry?: { readonly values?: () => Iterable<{ readonly state?: string | number; readonly inject?: readonly string[] }> } };
};
```

### `ServiceKey`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/service-access.ts`）。

取用一个服务需要的两样东西：它的 id，和按这个 id 取出来的值是什么类型。
`ServiceDefinition<T>`、`serviceKey<T>()` 和 `serviceView<T>()` 的结果都满足这个形状。
`service` 只存在于类型里，运行时没有这个字段。

```ts
type ServiceKey<TService = unknown> = { readonly id: string; readonly service?: TService };
```
