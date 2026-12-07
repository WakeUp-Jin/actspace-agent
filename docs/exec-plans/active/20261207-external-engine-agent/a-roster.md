# A 名册里的两个固定 Agent（Codex high，契约）

依据：设计规范第 4 节。

## 能改

- `packages/util/shared/src/space/agent.ts` 及 `@actspace/shared` 里对应的测试
- `packages/space/roster/**`
- 因为 `AgentOrigin` 多了一个值而编译不过的 `switch` 或映射：只加 `builtin` 分支（显示同 `user`），每处在报告里列出

## 契约

```ts
// packages/util/shared/src/space/agent.ts
export type AgentOrigin = "user" | "coordinator" | "evolved" | "migrated" | "builtin";
export type AgentEngine = "claude-code" | "codex";
export interface AgentEngineModel {
  readonly model?: string;   // 空 = 用 CLI 自己的默认
  readonly effort?: string;  // 空 = 用 CLI 自己的默认
}
// AgentRecord 加两个可选字段
readonly engine?: AgentEngine;
readonly engineModel?: AgentEngineModel;

export const BUILTIN_ENGINE_AGENT_IDS = {
  "claude-code": "agt_claude-code",
  codex: "agt_codex",
} as const;
export function isEngineAgent(record: Pick<AgentRecord, "engine">): boolean;
```

名册：

1. **写入。** 名册插件启动、读完已有记录后，`agt_claude-code`、`agt_codex` 不存在就写入；已经存在就不动（包括用户改过的 `engineModel`）。字段：名字 `Claude Code`、`Codex`，`scope: "global"`，`origin: "builtin"`，`engine` 对应，`engineModel` 不写。写法和旧配置迁移时直接写 `agent.json` 一样（去名册里找现有写法照用），不建 harness 配置目录。
2. **改。** 对 `origin: "builtin"` 的记录，`update` 只接受 `engineModel`；补丁里有别的字段就拒绝，错误码 `BUILTIN_READONLY`，写入前拒绝，文件不变。`engineModel` 的 `model`、`effort` 是字符串或省略，传空串等于省略。
3. **删。** `delete`、`deleteLocal`、`promote` 对内置记录拒绝，错误码 `BUILTIN_READONLY`。
4. **摘要。** 名册给协调 Agent 的摘要（`add_member` 用的那份）和 `list`、`detail` 都带上 `engine`；「是否可用」不在这里算（D 用驱动查）。
5. **校验。** `validateRecord` 接受新字段；`engine` 不是两个值之一、`engineModel` 不是对象时拒绝。
6. 名册 README 补一段：两个内置 Agent 怎么来、能改什么。

## 测试（`packages/space/roster/src/test/`）

| 用例 | 预期 |
| --- | --- |
| 空数据目录启动 | 两条记录写入，`list()` 里有它们，`origin: "builtin"`、`engine` 正确 |
| 已有记录且 `engineModel: {model:"opus"}`，再启动 | 不被覆盖 |
| `update(agt_codex, {engineModel:{model:"gpt-6.1-sol", effort:"high"}})` | 成功，重启后读回相同 |
| `update(agt_codex, {name:"X"})` | `BUILTIN_READONLY`，`agent.json` 字节不变 |
| `delete(agt_claude-code)` | `BUILTIN_READONLY`，目录还在 |
| 普通 Agent 的 `update`、`delete` | 行为和改之前一样（已有测试全过） |
| `agent.json` 里 `engine: "foo"` | 读取时按现有坏记录的处理方式跳过并记日志 |

## 验证命令

```sh
pnpm --filter @actspace/shared test
pnpm --filter @actspace/roster test
pnpm --filter @actspace/roster typecheck
tmp/build-lock.sh pnpm build:deps && pnpm --filter @actspace/desktop typecheck
```

预期全过。
