# H 验收（步骤计划，Sonnet + Codex，批 3）

依赖：A–G 全部合进本地分支，主会话已重新生成共用文件。所有命令在本 worktree 根目录跑。只写验收报告，不改代码；发现的问题写清复现步骤，交给主会话分派。

报告写到 `tmp/reports/v3-acceptance.md`，每一项一行：编号、结果（通过 / 不通过 / 没覆盖）、证据（命令输出的最后几行、截图路径或文件路径）。

## 第一部分：自动检查（Sonnet）

1. `pnpm typecheck`，预期退出码 0。
2. `pnpm test`，预期全部通过。
3. `pnpm test:scripts`，预期全部通过。
4. `pnpm check:docs && pnpm check:current-docs && pnpm check:packages && pnpm check:plugin-catalog && pnpm check:desktop-build-graph && pnpm check:hot-path-reads && pnpm check:frontend-tokens && pnpm check:frontend-theme && pnpm check:renderer-bridge && pnpm check:ipc-channels`，预期全部通过。

## 第二部分：命令行端到端（Sonnet）

用一个新建的数据目录 `tmp/v3-e2e-home`（`--data-dir`），模型连接从环境变量取（主会话给）。

5. **追加工具说明。** 在数据目录的 Harness 仓库里，用 `plugin_edit_start` / 写文件 / `plugin_edit_submit` 做一个只有 `context/tool/read_file/description.md`（`mode: append`，一句话）的包。预期：提交结果 `applied` 或 `pending-idle`，`effective: idle`；下一次运行的请求记录（`trace.jsonl` 里的 request）中 `read_file` 的说明以这句话结尾。
6. **覆盖系统提示段。** 用 `harness_inspect` 查 `system/core/identity` 的摘要，写一个 `mode: replace` 的覆盖。预期：请求记录里这一段是新文本。再把 `base` 改错重新提交，预期 `check-failed`，错误里有现在的默认文本和摘要。
7. **两个包覆盖同一个条目。** 预期第二个提交 `check-failed`，错误里写明已被哪个包覆盖。
8. **常驻上限。** 追加一段超过 8,000 字符的文本，预期 `check-failed`，错误里有已用、上限、这次要加的三个数字。
9. **包带 Skill。** 包里加 `context/skills/v3-demo/SKILL.md`，预期下一次运行的 Skill 目录里有 `v3-demo`。
10. **辅助提示词。** 覆盖 `prompt/session-title`，预期新会话的标题请求用的是新文本（看请求记录）。
11. **固定文本。** 覆盖 `message/tool-output/truncated-by-window`，让一个工具输出超长，预期截断提示是新文本。
12. **停用包。** 停用第 5 项的包，预期 `read_file` 的说明恢复成默认文本。
13. **提交信息。** `git log` 看 Harness 仓库的 `main`，预期第 5、6 项的提交有「依据」「评估」两个字段，「变更」写到文本条目。
14. **`harness_inspect` 的 `context`。** 不带 `entry`、带前缀、带完整 id 各查一次，预期返回 V3-03 第 7.1 节的内容。

## 第三部分：回放（Codex，完全访问）

15. 准备一个历史会话（一条消息、一个小 git 工作区），用 Harness 工程师的会话做一次被动修改，`replay` 填这个会话。预期：评估报告里有回放结果，判定是三种之一，两条轨迹能打开；提交信息的「评估」里有回放的结论。
16. 带附件的会话填进 `replay`，预期跳过并写明原因。

## 第四部分：Electron 实机（Codex，CDP）

开发版带 `ACTSPACE_INSPECT_MAIN=9229` 启动，用 playwright-core 连 9230，做法见 `docs/ORCHESTRATION_GUIDE.md`「主会话怎么检查」第 4 条。每项截图，亮色和暗色各一张。

17. 会话里让 Agent 给 `read_file` 的说明追加一句话：审批卡的摘要写出"追加文本 `tool/read_file/description`"，展开是文本对比；批准后，这一轮结束再发一条消息，上下文面板里 `read_file` 的说明标出是哪个包追加的。
18. 自进化页：第 15 项的被动修改在待审核列表里有改动种类标签；详情里有上下文改动一组和回放结果；页头有常驻用量。
19. 设置页插件包列表：第 17 项的包显示改了 1 个文本条目。
20. **覆盖过期。** 对用户的全局规则 `<主目录>/AGENTS.md` 写一个覆盖，批准生效后再改这个文件的内容。预期：下一轮这条覆盖停用，原文生效；自进化页显示"用户内容变了，覆盖已停用"的提醒。

## 第五部分：history（Sonnet）

21. 按 `docs/histories/` 的模板写 `docs/histories/2026-12/<日期时间>-harness-self-improve-v3.md`：做了什么、决策、验证结果（引用本报告）、「未验证与遗留」。
