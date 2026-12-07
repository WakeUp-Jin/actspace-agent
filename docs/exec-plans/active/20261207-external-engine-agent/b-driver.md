# B 驱动（Codex xhigh，契约）

依据：设计规范第 4 节「模型列表」、第 6 节、第 11 节、E24。驱动只管「怎么和这个 CLI 说话」，不碰 ActSpace 的日志、审批通道、名册。

## 能改

- `packages/external-engine/engine-driver/**`（批 0 已建空壳）
- 只读参考，不改：`packages/subagent/subagent/src/external-cli.ts`、`packages/subagent/subagent-codex/src/backend.ts`、`packages/subagent/subagent-claude-code/src/backend.ts`（找命令、JSON-RPC 收发、结束进程的现有写法，搬进来按下面补齐；删旧代码归 D）

## 契约（`src/index.ts` 导出）

```ts
export type EngineId = "claude-code" | "codex";

export interface EngineAvailability {
  readonly available: boolean;
  readonly command?: string;   // 找到的可执行文件绝对路径
  readonly reason?: string;    // 不可用时一句话，如「本机没有找到 claude 命令」
}
export function detectEngine(engine: EngineId, opts?: { env?: NodeJS.ProcessEnv }): Promise<EngineAvailability>;
// 结果缓存 60 秒；opts.env 用于测试注入 PATH

export interface EngineModelOption {
  readonly id: string;              // 传给 CLI 的值
  readonly label: string;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
}
export function listModels(engine: EngineId, opts?: { env?: NodeJS.ProcessEnv }): Promise<readonly EngineModelOption[]>;
// claude-code：固定 fable、opus、sonnet，efforts 都是 low、medium、high、xhigh、max（「默认」由界面自己加，不在列表里）
// codex：起一个 app-server，initialize 后调 model/list，取 supportedReasoningEfforts；失败或超时 10 秒返回 []

export interface EngineStartOptions {
  readonly cwd: string;
  readonly resumeId?: string;            // 外部会话编号：Claude 的 session id，Codex 的 thread id
  readonly model?: string;
  readonly effort?: string;
  readonly appendSystemPrompt?: string;
  readonly permission: "ask" | "full-access";
  readonly env?: Readonly<Record<string, string>>;   // 合并到 process.env 之上
  readonly autoAllowCommandPrefixes?: readonly string[];  // 如 ["actspace"]
  readonly command?: string;             // 覆盖可执行文件，测试用假 CLI
}

export interface EngineProcess {
  readonly engine: EngineId;
  readonly externalId: string;           // 新开时由驱动产生（Claude 用 --session-id 传入的 uuid，Codex 用 thread/start 返回的 id）
  readonly recordPath: string | undefined;
  readonly events: AsyncIterable<EngineEvent>;   // 进程退出后结束
  send(text: string): Promise<void>;     // 开始一次引擎对话；上一次 turn-end 之后可以再调
  steer(text: string): Promise<void>;    // 对话进行中插入；没有进行中的对话时抛错
  interrupt(): Promise<void>;            // 停当前对话，进程不退
  respond(requestId: string, decision: "allow" | "deny"): Promise<void>;
  close(): Promise<void>;                // 先 interrupt，2 秒没退出就结束进程；重复调用无害
}
export function startEngine(engine: EngineId, opts: EngineStartOptions): Promise<EngineProcess>;
// 命令找不到、进程 15 秒内没就绪、启动时报错：抛 EngineStartError，message 是 CLI 报错的第一行

export type EngineEvent =
  | { type: "text-delta"; messageKey: string; delta: string }
  | { type: "assistant-text"; messageKey: string; text: string; thinking?: string }   // 一段文字结束；thinking 只在有文字时给
  | { type: "tool-call"; callId: string; name: string; input: unknown }
  | { type: "tool-result"; callId: string; ok: boolean; output: string }               // 完整输出，不截断
  | { type: "usage"; model?: string; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  | { type: "approval"; requestId: string; callId?: string; kind: "command" | "file-change" | "tool"; name: string; input: unknown }
  | { type: "turn-end"; outcome: "completed" | "interrupted" | "failed"; error?: string };

export class EngineStartError extends Error {}
export function claudeRecordPath(cwd: string, sessionId: string, home?: string): string;
```

事件次序保证：同一个 `messageKey` 的 `text-delta` 都在它的 `assistant-text` 之前；`tool-call` 在它的 `approval` 和 `tool-result` 之前；`usage` 每次模型回复一条（Codex 用 `thread/tokenUsage/updated` 的 `last`）；每次 `send` 最后恰好一条 `turn-end`。

## 两个实现

| | Claude Code | Codex |
| --- | --- | --- |
| 启动 | `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`，新开加 `--session-id <uuid>`，接上加 `--resume <id>`；`--append-system-prompt`；`--model`、`--effort` 只在有值时加 | `codex app-server`；`initialize`（`capabilities.experimentalApi: true`）；新开 `thread/start`（`cwd`、`approvalPolicy`、`sandbox`、`developerInstructions`），接上 `thread/resume`；`send` 用 `turn/start`（`model`、`effort` 只在有值时带） |
| 关钩子（E24） | `--settings '{"disableAllHooks":true}'` | `-c features.hooks=false` |
| 权限 `ask` | `--permission-prompt-tool stdio`；收到 `control_request` 的 `can_use_tool` → `approval` 事件；`respond` 回 `control_response`（allow 带原 `updatedInput`，deny 带 message） | `approvalPolicy: "on-request"`、`sandbox: "workspace-write"`；`item/commandExecution/requestApproval`、`item/fileChange/requestApproval` → `approval`；`respond` 回 `accept`/`decline` |
| 权限 `full-access` | `--dangerously-skip-permissions` | `approvalPolicy: "never"`、`sandbox: "danger-full-access"` |
| 自动放行前缀 | `--allowedTools "Bash(<前缀>:*)"`，每个前缀一条 | 命令审批请求里命令（去掉 shell 包装后）以前缀开头 → 直接 `accept`，不发事件 |
| 其他请求 | — | 向用户提问等别的服务端请求一律拒绝，不发事件 |
| 插入 | 写一行 `user` 消息 | `turn/steer`（`threadId`、`expectedTurnId`、`input`） |
| 中断 | `control_request` `interrupt` | `turn/interrupt` |
| 记录路径 | `claudeRecordPath(cwd, id)`：`~/.claude/projects/<cwd 里非字母数字换成 ->/<id>.jsonl` | `thread/start`/`thread/resume` 返回的 `thread.path` |
| 思考 | `thinking` 块有文字才放进 `assistant-text.thinking` | 不给 |

Codex 的 `item/agentMessage/delta` → `text-delta`，`agentMessage` 完成 → `assistant-text`，`commandExecution`、`fileChange`、其他工具 item 开始 → `tool-call`（`name` 用 item 类型），完成 → `tool-result`。Claude 的 `stream_event` 里 `text_delta` → `text-delta`，`assistant` 消息里 text 块 → `assistant-text`，`tool_use` 块 → `tool-call`，下一条 `user` 消息里 `tool_result` → `tool-result`，`result` → `turn-end`。

## 测试

在 `src/test/fixtures/` 写两个假 CLI（Node 脚本，读标准输入、按剧本写标准输出），剧本用环境变量选。D 也会用它们，所以剧本要覆盖下表并在 README 里写清用法。

| 用例（两个引擎各一遍） | 预期 |
| --- | --- |
| 一次对话：文字 + 一个工具 + 文字 | 事件按次序；`usage` 有值；`turn-end` completed |
| `send` 后 `steer` | 假 CLI 收到插入（Claude 一行 user，Codex `turn/steer` 带正确 `expectedTurnId`） |
| `interrupt` | 发出中断；`turn-end` interrupted；进程还活着，能再 `send` |
| `close` 时假 CLI 不理中断 | 2 秒后进程被结束，`events` 结束 |
| `ask` 下工具审批，`respond` allow / deny | 假 CLI 收到对应回应格式 |
| 前缀 `actspace` 的命令审批 | Codex 自动 accept 不发事件；Claude 启动参数里有 `--allowedTools Bash(actspace:*)` |
| Codex 的提问类请求 | 自动拒绝，不发事件 |
| 启动参数 | 关钩子参数一定在；`model`/`effort` 有值才出现；`resumeId` 走接上；`full-access` 参数正确 |
| 命令不存在 | `detectEngine` 返回 `available:false`，reason 是「本机没有找到 claude 命令」；`startEngine` 抛 `EngineStartError` |
| 假 CLI 启动就退出并打印错误 | `EngineStartError.message` 是第一行 |
| `listModels("codex")` 对假 app-server | 返回剧本里的模型和强度；假 CLI 不回 → 10 秒内返回 `[]`（测试里把超时注入成短值） |
| `claudeRecordPath("/a/b.c", "x")` | `<home>/.claude/projects/-a-b-c/x.jsonl` |

真机测试（默认跳过，`ACTSPACE_ENGINE_LIVE=1` 才跑）：两个引擎各跑一句「只回复 OK」，确认文字、用量、`turn-end`、记录文件存在；再各跑一次带插入。这一条执行者自己跑一遍，结果写进报告，特别写清两个关钩子参数是否生效（用户的 Codex 有一个结束时播报语音的钩子：跑完没有播报才算生效）。

## 验证命令

```sh
pnpm --filter @actspace/engine-driver test
pnpm --filter @actspace/engine-driver typecheck
ACTSPACE_ENGINE_LIVE=1 pnpm --filter @actspace/engine-driver test -- live
```

预期全过；真机那条把输出结尾附在报告里。
