# E 会话回放（分工计划，Codex xhigh，批 1）

设计：[V3-03](../../../design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md) 第 4 节，[V2-02](../../../design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md) 全文。调查：**research/q8 全文**、q5 第 6 条（全局规则和 Skill 放进容器的位置）。依赖：A。

完全访问：要用 Docker 和网络。代理按 README 的命令设置。

## 做什么

在 `harness-evaluation` 里加回放。评估入参里带了回放会话（A 加的字段）时，在 Harbor 评估之后做：

1. **挑会话。** 每个会话取：用户第一条消息原文、工作区路径、用的模型、轨迹（research/q8 第 4 条）。带附件的跳过，工作区超过 200 MB 的跳过，都写明原因。评估设在云端、或者没有 Docker 时，整个回放跳过，标明"未回放"。
2. **生成题。** 每个会话一道 Harbor 格式的题：指令是第一条消息原文；环境是评估镜像加工作区副本（git 仓库只复制被跟踪的文件，否则复制全部）；没有判分器。镜像现在没有现成的，选一个 Debian 或 Ubuntu 系、带 apt 的基础镜像，理由写进报告。
3. **带上用户的全局规则和全局 Skill。** 按 research/q5 第 6 条的位置放进容器的数据目录和 HOME。
4. **跑。** 每个回放会话单独一次 Harbor 运行，关掉判分（`verifier.disable`），当前版本和候选版本各一次。读结果另写函数，不复用要求有分数的 `readResults`（research/q8 第 2 条）。
5. **模型。** 用原会话的模型：实现 A 加的"按模型取连接"（`agent-host` 的 `model-connection.ts`、桌面端的 `model-port.ts`、命令行的 `host-adapter.ts`）。取不到时用评估默认模型，写明。
6. **判定。** 两条轨迹先压缩：一行一个工具调用（可以复用 `session-transcript` 的折叠函数），再按总长度截断。发一次不属于任何会话的辅助请求，写法照 `desktop-app/src/complete-text.ts`，用 `llm.service` 的 utility 路由。两条轨迹匿名（甲、乙）、顺序随机；回答三选一加一句理由；换算成有改善、变差、没看出区别。判定提示词登记成文本条目 `prompt/replay-judge`。
   判定提示词写一个能用的草稿，批 2 由 F 统一改。
7. **写结果。** 写进 `EvaluationOutcome` 的回放结果和报告目录，带两条轨迹的位置。回放的结果不改变评估的结论，不退回修改。

## 先跑通一条

第一步用一个最小的会话（一条消息、一个小工作区）在当前版本上跑通一次回放，确认三件事：关掉判分后 Harbor 能正常结束并留下轨迹；容器里读得到全局规则和 Skill；结果目录的结构。任何一条不成立就停下，用 `hc send` 报告给主会话。

## 能改

- `packages/harness-evolution/harness-evaluation/`（包括 Python 适配器）
- `packages/host/agent-host/src/node-ports/model-connection.ts`
- `apps/desktop/src/main/runtime-v2/model-port.ts`
- `apps/cli/src/runtime-v2/host-adapter.ts`、`host.ts` 里模型连接的部分
- 以上的测试

不能改：`packages/util/shared`（A 的契约，要改就报告）、`plugin-manager`（D）。

## 不做

- 在用户机器上直接回放；上传到云端。
- 多轮对话的回放。
- 回放结果拦住提交。

## 验证

```sh
pnpm --filter @actspace/harness-evaluation test
pnpm --filter @actspace/agent-host test
pnpm --filter @actspace/agent-cli test
pnpm typecheck
```

预期全部通过。新测试：挑会话（带附件跳过、超大跳过、云端跳过）、题目目录的生成、匿名和随机顺序的换算（甲乙对调后结论一致）、轨迹压缩的长度上限、按模型取连接。另外交一份真实跑通的记录：命令、耗时、结果目录、判定。
