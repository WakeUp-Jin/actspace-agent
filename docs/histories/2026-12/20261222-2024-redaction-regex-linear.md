## [2026-12-22 20:24] | Task: 去掉网址用户名密码的正则改成线性的

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> （在后续事项里选了这一项）模型报错文本脱敏的正则在长文本上变慢。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/llm/llm-service`（`redaction.ts` 和新的测试文件）、`packages/workspace/workspace`（`workspace-environment-service.ts` 和测试）、文档。

**原来的情况**（技术债表 2026-12-19 登记的）：`redactLlmText` 里去掉网址用户名密码的正则 `/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi`，在一长串没有空白的字母数字上耗时随长度的平方增长。它处理的是模型调用出错时上游返回的错误文本，进来之前没有长度上限（两个传输引擎的 `classifyFailure` 都是先脱敏再截断），一次失败里要过好几遍（传输引擎、请求级脱敏的 `message` / `providerMessage` / `providerCode`、`agent-loop`）。这段时间里本机服务进程不响应别的请求。

查同样写法时发现 `sanitizeGitError`（git 命令失败时给界面的错误文本）用的是同一个正则，输入是 git 的输出，上限 256 KB。一起改了。

**Key Actions:**

- **`redactLlmText`**：正则换成 `/:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi`，先找字面量 `://`，再回头确认前面是协议名。替换串从 `$1[REDACTED]@` 改成 `://[REDACTED]@`（匹配从 `://` 开始，前面的协议名没有被动）。结果和原来完全一样。
- **`sanitizeGitError`**：同样的改法，替换成 `://<redacted>@`。
- **测试**：
  - 新文件 `packages/llm/llm-service/src/test/redaction.test.ts`（14 条）。这个函数原来没有自己的测试。6 条该遮的（大写协议名、`git+ssh`、空用户名、一行两个网址、`a://b://user@host`），5 条不该动的（路径里的 `@`、`mailto:`、前面没有协议名、协议名是数字、`://` 后面是空格），密钥和 Bearer 令牌 1 条，对照 1 条，耗时 1 条。
  - 对照那一条：把旧写法留在测试里当对照，按 `杂项://杂项@杂项` 的骨架生成 2 万条短文本（固定种子），两边的结果要一样；另外断言被改写的和没被改写的各超过 2,000 条（实际是 3,765 和 16,235）。
  - 耗时那一条：7 种 20 万字符、没有空白的输入，每种 1 秒内返回，结果对。
  - `workspace-environment-service.test.ts` 加 2 条：失败信息里工作区路径换成 `<workspace>`、网址里的用户名密码换成 `<redacted>`，不该动的原样留着；4 种 20 万字符的输出每种 1 秒内返回。用一个假的 git（`git switch` 失败并输出给定文本）走 `createWorkspaceBranch`。
- **文档**：技术债表「llm / 错误文本脱敏的耗时」一行删掉；新增一篇学习文档。

### 📊 量法和数据

**新用例在旧代码上失败。** 先写用例，把两处源码的改动暂存起来跑：

| 用例 | 旧代码 | 新代码 |
|---|---|---|
| `redaction.test.ts` 耗时那一条 | 失败，第一种输入 30,255 毫秒 | 通过 |
| `redaction.test.ts` 其余 13 条 | 通过 | 通过 |
| `workspace-environment-service.test.ts` 耗时那一条 | 失败，29,717 毫秒 | 通过 |
| 同一文件「hides the workspace path…」 | 通过 | 通过 |

除耗时两条以外在旧代码上都通过，说明它们记下的是原来的行为，改动没有改变结果。改完之后 `llm-service` 12 个文件 64 条通过，`workspace` 9 个文件 103 条通过、5 条跳过。

**反向核对 4 处。** 每次只把正则换成另一种写法：

| 文件 | 换成 | 失败的 |
|---|---|---|
| `redaction.ts` | 回头看的断言放在 `://` 前面：`/(?<=[a-z][a-z0-9+.-]*):\/\/…/` | 耗时那一条（19,137 毫秒） |
| `redaction.ts` | 不看前缀：`/:\/\/[^@\s/]+@/g` | 4 条：`://user@host`、`1://user@host` 被改了，对照不一致，耗时那一条里结果不对 |
| `workspace-environment-service.ts` | 回头看的断言放在前面 | 耗时那一条（18,766 毫秒） |
| `workspace-environment-service.ts` | 不看前缀 | 「hides the workspace path…」里不该动的那一段 |

**耗时**（同一台机器，每种取几遍里最快的一遍，毫秒）：

| 长度 | 输入 | 旧写法 | 新写法 |
|---|---|---|---|
| 4,000 | 纯字母 | 11.8 | 0.002 |
| 8,000 | 纯字母 | 48.9 | 0.002 |
| 16,000 | 纯字母 | 192.8 | 0.004 |
| 32,000 | 纯字母 | 794.6 | 0.007 |
| 32,000 | 字母 + `://` + 字母 | 836.6 | 0.047 |
| 200,000 | 纯字母 | 约 30,000（用例里量到的） | 0.042 |
| 200,000 | 一串数字 + `://user@host` | | 0.417 |
| 200,000 | `a://` 重复 5 万次 | | 0.758 |
| 1,000,000 | `a://` 重复 25 万次 | | 3.773 |

旧写法长度翻一倍、耗时翻四倍；新写法和长度成正比。

**等价性。** 除了用例里的 2 万条，改之前用临时脚本比过 40 万条随机文本，没有不一致。论证：匹配里的 `[^@\s/]+` 不含 `/`，所以一个匹配里不会有下一个 `://`；匹配以 `@` 结尾，`@` 不在协议名的字符里，所以下一个匹配回头看协议名时看不进上一个匹配。

### 🧠 Design Intent (Why)

- **选结果完全一样的写法，不选更短的**。`apps/desktop/src/main/renderer-error-log.ts` 的 `redact` 只写 `/:\/\/[^@\s/]+@/g`，不看前面是不是协议名，会多遮一些（`1://user@host`）。这次是修耗时，不想顺带改变哪些文本被遮掉，所以用回头看的断言保住原来的条件。
- **不先截断**。截断能给耗时封顶，但脱敏要在截断之前做：先截断的话，卡在截断处的密钥只剩半截，认不出来，会留在日志里。
- **没有登记成性能守卫**。性能约定 §9 的守卫只数次数，不量毫秒；正则的耗时没有次数可数。耗时用例留作普通单元测试：旧写法 30 秒，新写法不到 1 毫秒，时限 1 秒，机器慢几十倍也不会误报。`packages/util/shared/src/test/child-process-env.test.ts` 的「stays linear on a large value」是同样的先例。
- **`redactLlmText` 里另外两个正则没有动**。看过：`\b(?:sk|key|token)-…` 从字面量前缀开始；`Bearer\s+[^\s]+` 从字面量开始，后面两段字符集不相交。

### 📚 学习沉淀

新增 `docs/learnings/2026-12/unanchored-regex-starts-with-a-literal.md`：不锚定的正则要从字面量开始。同一类问题这是第三次修（上一次是 2026-11 的 `isCredentialEnvValue`），而且最容易想到的改法（把回头看的断言放在最前面）没有用。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有用真实的上游报错复现过「一次失败卡住服务进程多少秒」，耗时都是对函数本身量的。
  - 耗时的数只在 Linux、Node 22.24.0 上量过。Electron 主进程不走这两处（`redactLlmText` 在本机服务进程里，`sanitizeGitError` 也是）。
- **遗留**：
  - 没有把仓库里所有不锚定的正则都查一遍，只查了「协议名 + `://`」这个写法（另外几处都带 `^`）和「`://` + 用户名密码」这个写法。

### 📁 Files Modified

- `packages/llm/llm-service/src/redaction.ts`
- `packages/llm/llm-service/src/test/redaction.test.ts`
- `packages/workspace/workspace/src/workspace-environment-service.ts`
- `packages/workspace/workspace/src/test/workspace-environment-service.test.ts`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-12/unanchored-regex-starts-with-a-literal.md`
- `docs/learnings/README.md`
- `docs/histories/2026-12/20261222-2024-redaction-regex-linear.md`
