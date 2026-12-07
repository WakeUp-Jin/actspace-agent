# C 本机入口和 `actspace` 命令（Codex xhigh，契约）

依据：设计规范第 9、10 节，第 15.1 节第 6 条。

## 能改

- `packages/local-entrance/local-entrance/**`、`packages/local-entrance/actspace-cli/**`（批 0 已建空壳）
- `packages/space/tool-space/**`
- `packages/space/space/src/`：只加「直接记一条交付」的方法和测试
- `scripts/release-package.sh` 及其测试：把命令打进安装包
- 新插件要登记的清单文件（插件目录、默认 harness 里加载全局插件的那一处）；每处在报告里列出

## 契约

### 入口（`@actspace/local-entrance`，全局插件，提供一个服务）

```ts
export type EntranceCaller = { kind: "member"; sessionId: string } | { kind: "user" };
export type EntranceHandler = (params: unknown, caller: EntranceCaller) => Promise<unknown>;

export class EntranceError extends Error {
  constructor(readonly code: string, message: string);
}

export interface LocalEntranceService {
  readonly address: string;                    // 套接字路径；Windows 是命名管道名
  readonly cliBinDir: string | undefined;      // 放 actspace 启动脚本的目录；找不到为 undefined
  register(method: string, handler: EntranceHandler): () => void;  // 返回注销函数；重名抛错
  issueToken(sessionId: string): { token: string; revoke(): void };
}
```

- 地址：`homePath(dataRoot, "run", "entrance.sock")`；目录 0700、套接字 0600；启动时删掉残留的同名文件；插件停止时关闭并删文件。
- 方法名：`^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$`。
- 协议：一行一个 JSON。请求 `{"id":1,"method":"space.message","params":{…},"token":"…"}`；成功 `{"id":1,"ok":true,"result":…}`；失败 `{"id":1,"ok":false,"error":{"code":"…","message":"…"}}`。单行超过 1 MB 回 `REQUEST_TOO_LARGE` 并断开。
- 身份：带有效口令 → `member`；不带 → `user`；带了但无效或已作废 → `INVALID_TOKEN`。口令是 32 字节随机数的 base64url，只存在内存里。
- 错误码：`UNKNOWN_METHOD`、`INVALID_TOKEN`、`BAD_REQUEST`、`MEMBER_ONLY`，handler 抛的 `EntranceError` 原样带出，别的异常回 `INTERNAL` 并记日志。
- 内置方法 `meta.skill`：不要求身份，返回手册文字（见下）。
- `cliBinDir`：开发时指向 `packages/local-entrance/actspace-cli/bin`，打包后指向安装包里放命令的目录；照 nono、python-runtime 在开发和打包两种情况下找路径的现有写法做，在 README 里写清。

### Space 的方法（tool-space 注册）

tool-space 插件在 `local-entrance` 服务存在时注册下面的方法，和工具调用**同一份实现**：先把 `message_agents`、`board_read`、`board_update` 的逻辑抽成「按调用者会话执行」的函数，工具和方法都调它。调用者会话 → 所在 Space 和成员身份的算法与工具一致。

| 方法 | params | result |
| --- | --- | --- |
| `space.message` | `{to: string[], text: string}` | 与 `message_agents` 的返回相同 |
| `space.board.read` | `{section?: "tasks"\|"notices"\|"all", assignee?: string, status?: string}` | 与 `board_read` 相同 |
| `space.board.update-task` | `{taskId: string, status?: string, note?: string}` | 与 `board_update` 的 `update_task` 相同 |
| `space.board.post-notice` | `{text: string}` | 同上 `post_notice` |
| `space.board.withdraw-notice` | `{noticeId: string}` | 同上 `withdraw_notice` |
| `space.present` | `{path: string, description?: string}` | `{deliveryId, path}` |

- 都要求 `member`，否则 `MEMBER_ONLY`。权限规则和工具一样（只能改自己那条任务、归档的 Space 拒绝）。
- `space.present`：路径按调用者会话的工作目录解析，文件必须存在（`NOT_FOUND`）；调 Space 服务新方法 `recordDelivery({sessionId, path, description?})` 直接记一条交付，库里照常出现。新方法的记录格式和现有从 `present` 工具结果收进来的交付一致，看 `packages/space/space/src/deliveries.ts`。

### 给模型看的文字（tool-space 导出，沿用现有文本登记办法）

```ts
export function workerRoleTextForCommands(): string;  // 现有 Worker 角色文字里写工具名的地方换成对应命令
export function actspaceCommandManual(): string;      // `actspace --skill` 打印的手册：每条命令的用法、参数、输出、例子
```

D 把这两段追加到引擎的系统提示。`meta.skill` 返回 `actspaceCommandManual()`。

### 命令（`@actspace/actspace-cli`）

| 命令 | 方法 |
| --- | --- |
| `actspace space message --to <成员> [--to <成员>…] [<正文>]` | `space.message` |
| `actspace space board [--section tasks\|notices\|all] [--assignee <成员>] [--status <状态>]` | `space.board.read` |
| `actspace space board update-task <任务编号> [--status …] [--note …]` | `space.board.update-task` |
| `actspace space board post-notice [<正文>]` | `space.board.post-notice` |
| `actspace space board withdraw-notice <通知编号>` | `space.board.withdraw-notice` |
| `actspace space present <文件> [--description …]` | `space.present` |
| `actspace --skill` | `meta.skill` |
| `actspace --version` | 本地打印，不连入口 |

- 正文省略或写 `-` 时从标准输入读。
- 地址取 `ACTSPACE_ENTRANCE`，口令取 `ACTSPACE_TOKEN`（没有就不带）。
- 成功：标准输出打印 result 的 JSON，退出码 0。入口返回错误：标准错误打印 `<code>: <message>`，退出码 1。用法错误：退出码 2，打印这条子命令的用法。连不上入口：退出码 3，打印「连不上 ActSpace，它可能没在运行」。
- 构建：esbuild 打成单文件 `bin/actspace.mjs`，不依赖 `node_modules`。启动脚本 `bin/actspace`（sh）和 `bin/actspace.cmd`：有 `ACTSPACE_NODE` 就 `ELECTRON_RUN_AS_NODE=1 exec "$ACTSPACE_NODE" "<目录>/actspace.mjs" "$@"`，否则用 `node`。`ELECTRON_RUN_AS_NODE` 只设在这一条命令上，不往外传。
- 打包：`scripts/release-package.sh` 把 `bin/` 复制进安装包（位置和 `cliBinDir` 一致）。`.mjs` 和脚本不是 Mach-O，不加签名步骤。

## 测试

| 用例 | 预期 |
| --- | --- |
| 入口起在临时目录 | 套接字权限 0600；残留文件被替换 |
| 未知方法、坏 JSON、超长行 | `UNKNOWN_METHOD`、`BAD_REQUEST`、`REQUEST_TOO_LARGE` |
| 口令：有效、作废后、随便写 | member、`INVALID_TOKEN`、`INVALID_TOKEN` |
| `user` 调 `space.message` | `MEMBER_ONLY` |
| 方法和工具同一份实现 | 同一个 Space 夹具里，工具调用和方法调用写出的消息、看板变化一致 |
| 成员改别人的任务、归档 Space 里发消息 | 和工具相同的错误 |
| `space.present` | 文件不存在 `NOT_FOUND`；存在时 Space 的交付清单多一条 |
| 命令对假入口 | 每条子命令发出的 method 和 params 正确；标准输入正文；退出码 0/1/2/3 |
| 启动脚本 | 设 `ACTSPACE_NODE` 为当前 node 时能跑 `--version`；`ELECTRON_RUN_AS_NODE` 不泄到子进程以外 |
| 启动时间 | 开发机上用 Electron 跑 `actspace --version` 十次取中位数，写进报告 |

## 验证命令

```sh
pnpm --filter @actspace/local-entrance test && pnpm --filter @actspace/local-entrance typecheck
pnpm --filter @actspace/actspace-cli test && pnpm --filter @actspace/actspace-cli build
pnpm --filter @actspace/tool-space test && pnpm --filter @actspace/space test
pnpm test:release-scripts && pnpm check:packages
```

预期全过。`check:packages` 若因插件登记的生成文件过期而失败，写进报告，由主会话重新生成。
