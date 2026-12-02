# P4d 删除旧的 nono 评估路径（步骤计划，Sonnet）

背景：评估改用 Harbor（[V2-02](../../../design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md) 第 10 节）。旧的 `harness-evaluation` 包，以及沙箱里的 `evaluation` 用途要全部删掉。`--sandbox-inherited` 保留，因为 Harbor 的容器里要用它。

这个包先于 P0 做，P0 会在同一个路径上搭新的评估包骨架。

## 能改

只能改下面步骤里列出的文件。不运行 `pnpm install`：本包结束后，主会话统一更新锁文件。

## 步骤

1. 删除整个目录 `packages/harness-evolution/harness-evaluation/`。
2. 删除 `packages/host/agent-host/src/node-ports/harness-evaluation.ts` 和 `packages/host/agent-host/src/test/harness-evaluation-port.test.ts`。
3. `packages/host/agent-host/src/node-ports/index.ts`：删掉导出 harness-evaluation 的那一行。
4. `packages/host/agent-host/package.json`：删掉对 `@actspace/harness-evaluation` 的依赖。`packages/host/agent-host/tsconfig.build.json`：删掉指向 harness-evaluation 的 reference。
5. `packages/core/runtime/src/plugin-catalog.ts`：删掉 harness-evaluation 那一项（约第 140 行，"评估候选 Harness 时单独装配"）。
6. `scripts/contract-matrix/source-registry.mjs`：删掉第 31 行和第 104 行这两条 harness-evaluation 路径。
7. 沙箱的 `evaluation` 用途：
   - `packages/sandbox/sandbox/src/types.ts`：用途的联合类型里去掉 `"evaluation"`。
   - `packages/sandbox/sandbox/src/policy.ts`：删掉 evaluation 分支（约第 40–43 行）。
   - `packages/sandbox/sandbox/src/execution.ts`、`packages/sandbox/sandbox/src/service.ts`：删掉只为 evaluation 存在的代码。
   - `packages/sandbox/sandbox-nono/src/config.ts`：删掉 evaluation 专用的配置（约第 16–20 行，"排除 TMPDIR 组"）。
   - 测试 `packages/sandbox/sandbox/src/test/policy.test.ts`、`execution.test.ts`，`packages/sandbox/sandbox-nono/src/test/backend.test.ts`、`enforcement.test.ts`：删掉 evaluation 用例，其他用例保持不变。
   - 继承模式（inherited）相关的代码和测试**不要动**。
8. `packages/util/shared/src/ipc/usage.ts` 第 128 行的 `UsageAuxiliaryPurpose` **保持不变**：它是用量统计的分类，不属于沙箱。
9. 文档，只改描述，不重写：
   - `packages/harness-evolution/README.md`：删掉 harness-evaluation 那一行和依赖图里它的那条线；在第 39 行的路径列表里去掉 `harness-evaluation/src/service.ts`。
   - `packages/README.md` 第 21 行：从示例里删掉 `harness-evaluation`，保留另外两个示例。P0 会在同一路径建新包，名字不变，但这里不需要它当示例。
   - `packages/sandbox/README.md`：删掉评估用途的说明。
   - `docs/design-docs/execution-safety/agent-沙箱设计.md`：在第 6 节开头加一句"评估沙箱已删除，评估改用 Harbor，见 V2-02"，链接到 `../自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md`；把图和正文里的 harness-evaluation 改为过去时，或者删掉。
   - `docs/design-docs/execution-safety/README.md` 第 8 行：去掉"评估沙箱已实现"。
   - `docs/design-docs/架构优化/02-插件结构设计.md` 第 73、121 行：去掉 harness-evaluation。
   - `docs/exec-plans/tech-debt-tracker.md` 第 162 行：从包名列表里去掉 `harness-evaluation`。
   - `docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md` **不要手改**，由主会话重新生成。

## 验证

```sh
grep -rn "harness-evaluation\|HARNESS_EVALUATION\|HarnessEvaluation" packages apps scripts --include='*.ts' --include='*.tsx' --include='*.mjs' --include='*.json' | grep -v node_modules | grep -v /dist/
# 预期：没有输出
grep -rn '"evaluation"' packages/sandbox
# 预期：没有输出
pnpm --filter @actspace/sandbox test && pnpm --filter @actspace/sandbox-nono test && pnpm --filter @actspace/agent-host test
# 预期：全部通过（包名以各自 package.json 为准）
pnpm check:docs
# 预期：通过
```

`pnpm typecheck` 要等主会话更新锁文件之后才能跑，不在本包里跑。
