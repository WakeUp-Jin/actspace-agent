# 插件包的结构

什么时候读：要新建或修改一个插件包，需要知道每个文件怎么写、能 import 什么。

插件包是仓库里 `bundles/` 下的一个文件夹：一个或多个插件，加一份 `patch.yml`，说明它对组合做什么。Agent 写的单位就是插件包。包也可以只带上下文文件（`context/`），不带插件，用来改发给模型的文字，见 `context.md`。

```
bundles/weather/
  package.json            包：名字、版本、说明
  patch.yml               这个包对组合做什么
  plugins/
    weather-tools/
      manifest.json       插件清单，静态数据
      plugin.ts           入口，导出 apply(ctx, config)
      *.ts                其它源码
  context/              上下文文件：对提示词、工具说明等文本的追加或覆盖，和这个包带的 Skill。可以没有
```

可以直接抄 `templates/tool-bundle/`，它是一个完整的"注册一个工具"的插件包。

## 启用：写进 `harness.yml`

新建的插件包，必须把包名写进仓库根 `harness.yml` 的 `bundles` 列表，才会被检查、构建和加载。

```yaml
bundles:
  - weather
overrides: []
```

- 文件夹存在、但不在 `bundles` 里：算"已写好、未启用"，不检查、不加载。
- `bundles` 里写了、文件夹不存在：检查不通过。
- 用 `copy` 复制出来的包，Host 已经写进去了。
- 顺序有意义：按 `bundles` 的顺序依次应用各包的 `patch.yml`。

## `package.json`

| 字段 | 要求 |
|---|---|
| `name` | 和文件夹名相同。小写字母、数字、连字符，例如 `weather-tools` |
| `version` | 包的版本，例如 `0.1.0` |
| `description` | 一句话说明。显示在设置页 |
| `type` | 必须是 `"module"`。插件代码按 ES 模块检查和构建 |

不认识的字段会被拒绝。不要写 `dependencies`：这一版不安装 npm 依赖。

## `patch.yml`

写这个包对组合做什么：`insert`、`replace`、`disable`、`config` 四种。写法见 `composition.md`。

## 只有上下文文件的包

一个包可以只有 `context/`，没有 `plugins/`，也没有 `manifest.json`。这时 `package.json` 和 `patch.yml` 照常要有，`patch.yml` 写成空列表 `[]`，包名照常写进 `harness.yml` 的 `bundles`。

- `context/` 整个排除在插件代码的检查和构建之外，原样复制进产物。里面的 Skill 带的脚本不会被当成插件代码检查，也不能 import 应用里的包。
- 这类包也有自己的检查（上下文文件的规则见 `context.md`）、构建产物和审批。
- 生效时机固定是空闲后；同时带代码时，按较慢的那一类。
- 停用这个包，它的上下文文件就全部不再应用，默认文本自动恢复。

## `manifest.json`

插件清单是静态数据，Host 不执行代码就能读到。审批卡展示的"需要哪些能力"来自这里。只认这个文件；复制出来的源码里即使还带着原来的清单代码，也只是普通代码。

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 必须是 `custom.<包名>.<插件名>`。插件名只能用小写字母、数字、连字符 |
| `title`、`description` | 是 | 显示用 |
| `host` | 是 | `{ "required": [...], "optional": [...] }`，需要的 Host 能力，例如读文件、联网、执行进程。没有就写两个空数组 |
| `injects` | 是 | 依赖的服务。没有就写 `[]` |
| `optionalInjects` | 否 | 可有可无的服务。代码里要自己处理服务不存在的情况 |
| `contributions` | 是 | `{ "services": [], "tools": [], "events": [] }`。提供的服务、工具、事件，没有就写 `[]`。提供上下文来源的插件再加 `contextSources` |
| `entry` | 否 | 入口文件，插件文件夹里的相对路径，以 `.ts` 结尾。默认 `plugin.ts` |
| `copiedFrom` | 否 | `{ "plugin", "version" }`。只有复制出来的插件才有，由 Host 在复制时写入。不要手写 |

- 不认识的字段会被拒绝，错误里会列出能用的字段。
- 清单和代码要一致：代码里注册了的工具，要写进 `contributions.tools`；用了的服务，要写进 `injects`。组合检查靠清单判断工具名冲突和服务有没有人提供。

## 入口 `plugin.ts`

入口导出 `apply(ctx, config)`。

- `ctx` 是插件的上下文。用它取服务、提供服务、登记钩子。
- `config` 是这个插件的配置，见 `configuration.md`。
- 清理工作用 `ctx.effect` 登记，插件卸载时自动执行。清理函数的写法有一条要特别注意，见 `extension-points.md`。
- 抛错表示加载失败。错误信息要写清楚缺什么，Agent 和用户都会读到。
- 新写的插件推荐用 `@actspace/plugin-sdk` 提供的函数。签名见 `references/api/`。

## 能 import 什么

| 来源 | 说明 |
|---|---|
| 相对路径 | 同一个插件包里的文件，不能指到包外面 |
| `node:` 内置模块 | 例如 `node:fs`、`node:path`。必须带 `node:` 前缀，写 `fs` 会被拒绝 |
| `@actspace/plugin-sdk` | 新写的插件推荐只用它。它是稳定的入口，内部包改名或调整不影响用它的插件 |
| 应用自带的包 | 内置插件用到的内部包和第三方包。复制出来的内置插件源码，不用改 `import` 就能用 |

不能用的只有两种：

- 应用里没有的包。这一版不安装 npm 依赖。需要的代码写进这个插件包。
- 检查看不清依赖的写法：运行时才拼出来的 `import()`、`require`、`eval`、`import x = require()`。`import("./固定路径.js")` 这种参数是字符串字面量的可以。

补充：

- 只做类型导入（`import type`）不受名单限制，但类型检查要能找到它的声明。
- 应用自带的包叫共享模块。不确定某个包能不能导入，直接写，提交的检查会逐条告诉你哪一行不行。想读它的源码，去 `package-sources/`，见 `locate.md`。
- 内部包没有稳定承诺。应用升级后它们可能变化，用了内部包的插件可能要跟着改。
- 运行时，导入的说明符会被改写成应用里那一份包的地址并校验哈希，所以你拿到的就是应用里的那一份。

## 构建

- 每个 `.ts` 编译成同名的 `.js`，不打包。其它文件（例如提示词文本）原样带上。`context/` 下的文件全部原样复制，不编译。
- 产物按内容哈希存放，写入后不再改动。
- 应用升级后，启动时会把所有自写插件包重新检查、重新构建。不通过的包会被跳过，被它替换的内置插件自动恢复；原因带文件和行号，在 `harness_inspect` 里能看到。

## 安全

代码在应用进程里运行，没有隔离。安全靠提交时用户那一次审批。不要写你不愿意让用户在 diff 里看到的东西。
