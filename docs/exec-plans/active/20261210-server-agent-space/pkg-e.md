# 包 E：界面（步骤计划）

只改 `apps/desktop/src/renderer/`。不跑 `git add/commit/stash/checkout`。依赖包 A 的类型（`AgentRecord.server`、`origin: "server"`、`SpaceMember.location/serverMode`、`SpaceLibraryEntry.from`、`contract.spaces.setServerMode`、`hostIdOfServerAgent`）。主进程接线是包 D 的事，这里先用 mock 跑通。

规则只看这两处，不另读别的设计：

- [Space 界面规范](../../../design-docs/多智能体协作/front-space-V1-界面规范.md) 第 23 节（逐条照做）。
- [demo](../../../design-docs/多智能体协作/server-agent-space-demo.html)：第 8 项看「乙」，其余看「甲」；第 4 项看「Space 设置 › 成员」那一块。

外部引擎 Agent（Claude Code、Codex）是最近的先例：凡是界面上判断引擎 Agent 的地方（搜 `engine-agent.ts` 的导出在哪些文件被用），服务器 Agent 大多要在同一处加一个分支。

## 1. 头像

- 源图 `docs/design-docs/多智能体协作/assets/demo/server-agent-avatar-source.png`（1254×1254）。裁掉四周留白，让角色占画面的比例接近 `assets/subagents/companion-10.webp`，缩到 128×128，存成 `assets/space/server-agent.webp`（本机没有 webp 编码器就存 `server-agent.png`），在 `assets/space/README.md` 加一行来源（2026-12-10，AIAPI gpt-image-2.6 生成，用户选 A4）。
- `components/space/avatar/avatar-assets.ts` 显式导入它；`AgentAvatar.tsx` 在 `origin === "server"` 时画这张，不参加头像补号。

## 2. 服务器 Agent 的视图

- 新文件 `components/space/roster/server-agent.ts`，仿 `engine-agent.ts`：`isServerAgent(record)`；`useServerAgentView(record)` 返回 `{ hostId, role: "agent" | "hand" | null, model: string | null, toolCount: number | null, state: "connected" | "offline" | "removed" }`。数据从现有的 `target/host-directory.ts`（角色、模型、连接状态）和 `target/hand-directory.ts`（工具数）按 `hostIdOfServerAgent(record.id)` 取；设置里没有这台服务器时 `state` 是 `"removed"`。
- 新组件 `components/space/roster/ServerTag.tsx`，仿 `TemporaryTag.tsx`，文字「服务器」。

## 3. 逐处改

每处的文字和行为以界面规范第 23 节为准：

| 地方 | 文件 |
| --- | --- |
| 名册卡片 | `components/space/roster/RosterList.tsx` |
| Agent 详情（「去设置」打开 设置 › Agent 服务器 并展开这台；手的「在它下面新建会话」置灰） | `components/space/roster/AgentDetailView.tsx` |
| 加成员弹窗 | `components/space/dialogs/AddMemberDialog.tsx` |
| 成员面板的行（说明那句、连不上、服务器已移除） | `components/space/panel/MemberRow.tsx` |
| 成员头部 | `components/space/session/MemberHeader.tsx` |
| Space 设置 › 成员（开关「当 Agent」，改了调 `spaces.setServerMode`，toast「已保存」） | `components/space/settings/MemberRow.tsx`、`MembersSection.tsx` |
| 成员设置弹窗（服务器成员不出模型选择，入口照引擎成员的做法） | `components/space/dialogs/MemberSettingsDialog.tsx` |
| 库（发送者带「服务器」胶囊） | `components/space/panel/LibraryPanel.tsx`、`library-model.ts` |
| 成员会话的输入区（和引擎成员同样的隐藏项） | `components/space/model/use-session-engine.ts` 及用到它的 `ConversationView.tsx`、`SpaceDock.tsx`、`SpaceObjectMenu.tsx`、`SpaceRightPanel.tsx` |
| `send_file` 工具行的标题「发文件 〈文件名〉 → 电脑 · 〈大小〉」 | 搜 `present` 在工具行标题里怎么取，按同样的地方加 |
| 新建会话页 Agent 选择器（列配了模型的服务器，手不列；选了就把运行目标设成这台服务器） | `components/space/roster/NewSessionAgentPicker.tsx`、`target/use-run-target.ts` |
| 「运行位置」菜单去掉「远端机器」和子菜单 | `components/composer/RunLocationMenu.tsx`（删「远端机器」项和 `HostList`）、`components/composer/RunTargetRow.tsx`（不再传 `hosts`、`onSelectHost`）、`target/use-run-target.ts`（去掉 `choiceHosts`）、`target/run-location-hosts.ts`（没有用处了就删，连同它的测试） |

已有的远程会话：状态行照旧显示服务器名，不受上面最后一行影响。

## 4. mock

- `mock/space-fixture.ts`：名册加两条服务器 Agent：EV2（`agt_srv_ev2`，配了模型）、EV（`agt_srv_ev`，手）；对应的 hostId 要和 `mock/hands-fixture.ts`、主机列表 mock 里已有的服务器对上（没有就加）。一个 Space「发布验收」带上这两个成员（EV2 `serverMode: "agent"`，EV `"hand"`），库里有一个 `from: { hostId }` 的文件。
- `mock/space-handlers.ts`：处理 `setServerMode`。

## 5. 测试

在 `apps/desktop/src/renderer/test/` 加 `server-agent-ui.test.tsx`：

- 名册卡片：EV2 有「服务器」胶囊和模型名，EV 的模型位写「手」。
- 详情：没有「编辑」「删除」；EV 的「在它下面新建会话」是禁用的。
- 加成员弹窗：EV 行有「手」。
- Space 设置 › 成员：EV2 的开关能切，切后调了 `setServerMode`；EV 的开关禁用。
- 成员面板：EV2 说明「在服务器上」，切成手后变「手 · 12 个工具」（工具数按 fixture）；连不上时说明「连不上」。
- 新建会话选择器：列 EV2，不列 EV。
- 「运行位置」菜单里没有「远端机器」。

改了 `RunLocationMenu` 后，原有测试里断言「远端机器」的要改成断言它不在，不能直接删测试。

## 6. 验证

```bash
pnpm --filter @actspace/desktop typecheck
pnpm --filter @actspace/desktop test
pnpm check:frontend-tokens
pnpm lint
```

预期全部通过。然后 `pnpm --filter @actspace/desktop dev:renderer` 用 mock 打开，按第 3 节表格逐处截图（浅色、深色）存到 `tmp/acceptance/server-agent-ui/`，和 demo 对应项并排看一遍。

## 报告

改了哪些文件；第 6 节每条命令的结果；截图目录；和 demo 或第 23 节不一致的地方。
