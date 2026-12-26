# `harness.yml` 和 `patch.yml` 的写法

什么时候读：要启用、停用、替换插件，或者改某个插件的配置。

## 组合是怎么叠出来的

最终挂载的插件清单叫组合。按这个顺序叠加：

1. 内置清单（已经应用了设置里的开关）。
2. 各插件包的 `patch.yml`，按 `harness.yml` 里 `bundles` 的顺序。
3. `harness.yml` 的 `overrides`，最后应用。

内置插件的开关在设置里，不写进 `harness.yml`。

## `harness.yml`

```yaml
bundles:            # 启用的插件包，按顺序应用
  - weather
  - my-fs-read
overrides:          # profile 自己的覆盖，最后应用
  - config: { target: weather-tools, config: { unit: celsius } }
```

- `bundles`：启用的插件包名，不能重复。包名只能用小写字母、数字、连字符。
- `overrides`：只能写 `disable` 和 `config`。写 `insert` 或 `replace` 会被拒绝，它们只能写在插件包的 `patch.yml` 里。
- 文件夹存在但不在 `bundles` 里，就是已写好、未启用。

## `patch.yml`

一个列表，每一项只有一个键：

```yaml
- insert: { id: weather-tools, plugin: ./plugins/weather-tools }
- replace: { target: filesystem-read, plugin: ./plugins/my-fs-read }
- disable: subagent-codex
- config: { target: weather-tools, config: { unit: celsius } }
```

| 操作 | 作用 | 说明 |
|---|---|---|
| `insert` | 挂上自己的一个插件 | `id` 是新的条目 id，不能和已有的条目 id 重复；`plugin` 是 `./plugins/<插件文件夹>` |
| `replace` | 用自己的插件替换一个内置插件 | `target` 是被替换的条目 id；新插件要接手被替换插件声明的全部服务 |
| `disable` | 停用一个内置插件 | 只是不挂载，应用里的代码不动 |
| `config` | 改一个插件的配置 | `target` 是条目 id；不能放密钥，见 `configuration.md` |

规则：

- 条目 id：小写字母、数字、连字符，例如 `weather-tools`。它不是 `manifest.json` 里的 `id`。清单里的 `id` 是 `custom.<包名>.<插件名>`；`patch.yml` 的 `insert.id` 是挂载时用的条目 id。
- `plugin` 路径只能是 `./plugins/<文件夹名>`，文件夹里要有 `manifest.json` 和入口文件。
- `replace` 和 `disable` 的目标可以是任何一个内置插件：工具插件、内核插件、Host 插件，也可以是前面的包 `insert` 进来的条目。
- 目标不存在时，错误里会列出现有的条目 id。也可以用 `harness_inspect` 的 `plugins` 查全部条目 id。
- 一个包可以写多项，按顺序应用。

## 改完之后组合要能成立

检查只看一件事：改完之后组合能不能成立。不看"这个插件允不允许改"。

- 每个被依赖的服务都有人提供。停用了提供服务的插件又没有替代，检查会指出哪个服务没人提供、哪些插件在依赖它、原来是谁提供的。
- 工具名不冲突。两个插件提供同名工具，检查会指出是哪两个。
- `insert` 的 id 没被占用。
- 契约和 Host 能力对得上。

## 停用的效果

- 停用一个替换了内置插件的插件包（从 `harness.yml` 的 `bundles` 去掉），被替换的内置插件自动恢复。
- 删除一个插件包：删文件夹，同时从 `bundles` 去掉。

## 什么时候生效

由 Host 从改动算出来，你不用选。同一次修改涉及几类插件，按最慢的那一类。规则见 `modify-builtin.md`，实际结果看 `plugin_edit_submit` 返回的 `effective`，改之前也可以看 `harness_inspect` 里每个插件的"改它之后何时生效"。
