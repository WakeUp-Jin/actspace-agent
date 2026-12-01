# 插件之间只通过服务和普通数据往来

什么时候读：写会和别的插件打交道的代码；复制出来的插件在替换后行为变了；怀疑"两份相同的代码"带来的问题。

## 为什么有这条规则

复制出来的插件引用的是应用里那份内部包；内核的产物里可能已经带着同一个包的另一份。**两份相同的代码同时存在**时，有三样东西会对不上：

1. 类的身份：两份里的同名类不是同一个类，`instanceof` 判断为假。
2. Symbol：每份代码各自创建的 `Symbol()` 是不同的值，一边写的状态另一边读不到。
3. 模块级的缓存和变量：各持一份，互相看不见。

所以插件之间只通过服务和普通数据往来。

## 规则

| 规则 | 怎么做 |
|---|---|
| 跨插件不用 `instanceof` 判断 | 错误和结果按数据的形状识别，例如检查 `name` 和某个字段是否存在 |
| 跨插件不共用 Symbol 和模块级状态 | 状态放在服务的实例里。要跨插件共享就提供服务 |
| 服务的键是普通数据 | 用字符串，不依赖对象身份 |
| 服务只交出行为 | 不把"类"本身当服务的内容交出去，否则换掉其中一个，所有使用方拿到的类都变了 |

## 对照

不好：

```ts
// 在另一个插件里抛的错，这里认不出来
if (error instanceof SomeRuntimeError) retry();

// 把状态挂在 Symbol 上，副本里的 Symbol 是另一个
const KEY = Symbol("state");
session[KEY] = value;

// 模块级缓存，出现两份时各用各的
const cache = new Map();
```

好（示意写法，提供服务的真实函数见 `references/api/` 里服务那一篇）：

```ts
// 按形状识别
const isSomeError = (e: unknown): e is { name: "SomeRuntimeError"; failure: { code: string } } =>
  typeof e === "object" && e !== null && (e as { name?: unknown }).name === "SomeRuntimeError";

// 状态放在 apply 里创建的实例里，通过服务交出行为
export async function apply(ctx: Ctx) {
  const state = new Map<string, string>();
  ctx.provide("my.service", { get: (k: string) => state.get(k), set: (k: string, v: string) => void state.set(k, v) });
}
```

要读别的插件在会话上留下的状态时，不要自己造 Symbol。用对方通过服务交出的函数。如果非要用 Symbol 当键，用 `Symbol.for("<固定字符串>")`，副本和原件按同一个字符串拿到同一个键。

## 写自己的插件时

- 别人通过服务用你，你就不要把类、Symbol、模块变量当作服务内容。
- 你用别人的服务，只调用它交出的函数，不依赖它返回的对象是哪个类的实例。
- 服务被别的插件依赖，意味着你改它要等没有对话在运行时才生效，也意味着替换它的新插件要接手它声明的全部服务。

## 遇到解耦没做好的插件

复制出来、不改就提交，行为应该和内置的完全一样。如果不一样：

- 先查是不是上面三种之一：`instanceof`、Symbol、模块级状态。
- 这是这个内置插件和别的模块缠在一起的缺陷，不是"这个插件不能改"。把现象、插件名和你查到的原因告诉用户，让他们决定是继续解耦，还是换一种改法（例如用工具钩子，不替换整个插件）。
- 不要为了绕过去，把别的插件的代码也复制进来硬凑。
