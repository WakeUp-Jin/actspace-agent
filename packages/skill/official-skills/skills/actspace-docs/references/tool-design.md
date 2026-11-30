# 怎么写好一个工具定义

什么时候读：要新增一个工具，或者要改一个工具的名字、描述、参数、返回。

工具由两部分组成：定义（名字、描述、参数、权限声明）和执行函数。用 SDK 的 `defineTool` 写，签名见 `references/api/`。可以直接抄 `templates/tool-bundle/`。

## 定义的字段

| 字段 | 要求 |
|---|---|
| `name` | 只能用字母、数字、下划线、连字符。不能和内置工具或别的插件的工具重名，重名检查不通过。同时要写进 `manifest.json` 的 `contributions.tools` |
| `description` | 给模型看的。写法见下一节 |
| `inputSchema` | 根必须是 `type: "object"`。能用的关键字见下面 |
| `effects` | 工具用到的能力：能力 id、方式（`read`、`write`、`execute`、`use`）、资源范围。它决定权限和审批 |
| `modes` | 自写工具只在 Agent 模式下可见，不管这里写什么 |
| `concurrency` | `read-only`、`declared-safe`、`exclusive` 三选一。除了 `exclusive`，同一步里的多个调用可以并发 |
| `sensitiveArgumentPaths` | 参数里的敏感字段路径。记录里会遮住它们 |
| `definitionVersion` | 默认 1。改了正在运行的工具的描述、参数、权限声明或并发类别时，把它加 1，修改才能在下一步生效；不加的话，运行中的工具表不接受同一版本的不同定义，提交时就会判成下一条消息生效，审批卡和结果里都会写明（只认写成字面量的定义；算出来的定义要到应用时才发现，同样改在下一条消息） |

### `inputSchema` 能用的关键字

`type`、`properties`、`required`、`additionalProperties`、`items`、`enum`、`const`、`default`、`minItems`、`maxItems`、`minLength`、`maxLength`、`pattern`、`minimum`、`maximum`，以及 `title`、`description`。

- 不要用 `$ref`、`oneOf` 等组合关键字，运行时的校验器不认它们。
- 没有参数的工具写 `{ type: "object", properties: {}, additionalProperties: false }`。
- 默认值写在参数的 `default` 里，运行时会补上。
- 写了 `additionalProperties: false`，模型多传的参数会被拒绝并告诉它哪个参数不认识。

## 描述怎么写

- **删掉显而易见的约束。** 文件不存在会读取失败，这种模型从结果里就能学到，不用写。
- **描述行为，不描述实现。** 说工具做什么、返回什么；不写内部机制和强制执行的细节。
- **参数的规则写在参数上。** 默认值、范围、什么时候该设置，写进那个参数的 `description` 或 schema，不要堆在工具描述里。
- **每个事实只说一次。** 不要在工具描述里重复参数描述，也不要在一个工具里重复另一个工具的规则。
- **关键约束放在显眼处。** 有破坏性影响、需要先校验的，写在描述的前面。
- **先说什么时候用，再说怎么用。** 模型靠描述决定要不要调用它。

## 返回什么

执行函数返回一个结果：

| 字段 | 说明 |
|---|---|
| `status` | `"completed"` 或 `"failed"` |
| `summary` | 一句话，给界面和记录看 |
| `modelOutput` | 给模型看的内容，一组文本块 |
| `failure` | 失败时的 `code`、`message`、`retryable`。用 SDK 的 `toolError(code, message)` 生成 |

- 返回有界的输出。结果里给标识或路径，让模型需要时再读详情；不要把整份日志、整个文件倒进去。
- 截断了就明说截断了，并告诉模型怎么拿到更多。
- 可以附带少量可能马上要用的相邻信息（局部性），但要有上限。
- 失败要写清楚：出了什么错、模型下一步可以怎么做。不要只写"失败"。
- 抛出的错误会被记成执行失败；能预见的失败，返回 `failed` 比抛错信息更完整。

## 权限

自写工具按自己声明的权限规则走。**没有声明权限规则的工具，每次调用都询问用户。**

- 只读、没有副作用的工具，声明对应的 `effects` 和权限规则，用户就不会被每次调用打扰。
- 会写文件、执行进程、联网的工具，声明准确的 `effects`。不要为了少弹审批把它们写成只读。
- 需要的 Host 能力要写进 `manifest.json` 的 `host.required`。审批卡会把它展示给用户。

## 检查清单

提交前对一遍：

1. 名字不重名，已经写进 `contributions.tools`。
2. 描述里没有实现细节，也没有重复参数描述。
3. `inputSchema` 只用了支持的关键字，必填项写在 `required`。
4. 输出有界；失败有 `code` 和 `message`。
5. `effects` 如实声明，`host.required` 里有对应能力。
6. 清理函数不会中断已经开始的调用（见 `extension-points.md`）。
