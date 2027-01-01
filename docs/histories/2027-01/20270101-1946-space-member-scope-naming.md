## [2027-01-01 19:46] | Space 成员按负责范围划分和起名

### 🤖 Execution Context

Cursor Cloud Agent，macOS 云端环境，未连接真实模型服务。

### 📥 User Query

> Space 里协调 Agent 建的成员都叫「前端开发」，名字和描述不合理，前端的活都给一个成员就没有意义。讨论后定下：成员按负责的范围划分，开始范围大，做着做着从里面分出更具体的成员（例如从「验收」分出「前端界面验收」「后端测试代码验收」），大范围和具体范围同时存在，Space 覆盖的范围越来越完整。改提示词，并由工具拒绝空描述和重名。

### 🛠 Changes Overview

**Scope:** `@actspace/tool-space`、`@actspace/space`、多智能体协作设计文档

**Key Actions:**

- **协调 Agent 的系统提示**：去掉「名字按角色起」。改为成员各负责一块范围；什么时候从大范围里分出更具体的成员；名字、描述、工作指引各写什么；派活给范围最具体的成员，成员手上有活时同一块的活等回报后再派；几个成员同时改代码时写明各自的分支和工作树。
- **`add_member`**：`description` 改为必填，为空返回 `descriptionRequired`。工具说明同步改口径。
- **重名检查**：Space 服务在新建局部成员和 `update_member` 改名时，拒绝和本 Space 其他成员相同的名字（去首尾空白、不分大小写），返回 `memberNameTaken`。
- **文档**：概念决策记 B19；协调 Agent 规范第 4、5 节；留意事项 L21；`tool-space` README；发布记录。

### 🧠 Design Intent (Why)

12-25 为了不让成员叫「模型选择栏修复」这类任务名，规定按角色起名。角色只有一个维度，一个前端项目里几乎所有活都是「前端开发」，需要第二个人时只能加模型名或字母后缀，派活时也分不出该给谁。改成按范围划分后，名字和描述本身就是派活依据，新增成员等于把范围划得更细。

只改提示词上次从一头摆到了另一头，所以两条能机械判断的规则交给工具拒绝，报错里写明怎么改。什么时候该细分、范围怎么划仍然靠提示词。

描述必填只放在工具层：新建局部成员的只有协调 Agent 的这个工具，要告诉模型怎么改也在这一层。重名检查要读当前成员，放在服务的串行更新里，新建和改名共用。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有用真实模型跑过，不知道各家模型实际会怎么划范围、会不会分得过细。建议在一个真实 Space 里连续派几件前端的活，看名字、描述和派给谁。没有做 Electron 界面验收，这次没有改界面。
- **遗留**：已有成员不会自动改名，要让协调 Agent 用 `update_member` 改或手动改。成员面板的成员行不显示描述和模型，用户要点进设置才看得到，这次没做。协调 Agent 不能移除成员，细分出来的成员只增不减，记在留意事项 L21。

### 📁 Files Modified

- `packages/space/tool-space/src/texts.ts`、`packages/space/tool-space/src/tools.ts`
- `packages/space/space/src/service.ts`、`packages/space/space/src/texts.ts`
- `packages/space/tool-space/src/test/lifecycle.test.ts`、`packages/space/space/src/test/member-edit.test.ts`、`packages/core/runtime/src/space-acceptance.test.ts`
- `docs/design-docs/多智能体协作/agent-space-概念决策.md`、`agent-space-V1-03-Space与协调Agent.md`、`agent-space-后续需要留意的事情.md`
