## [2026-12-04 23:46] | Task: 修复 Space guidance 导致 Harness 合并失败

### 🤖 Execution Context

- **Agent ID**: `fix-b3`
- **Base Model**: GPT-6（会话未提供具体子型号）
- **Runtime**: Codex CLI

### 📥 User Query

> 修复协调者 add_member 创建局部 Worker 后 guidance 未提交导致所有自进化合并失败；检查 Agent 配置生命周期的其他写入，安全修复旧版本遗留文件，不放宽 main 脏树检查。先失败测试后最小修改，不提交代码，不触碰验收进程及现场数据。

### 🛠 Changes Overview

**Scope:** `space`、`roster`、`harness-repo`、`plugin-manager`。

- Space 经 Harness 仓库创建并提交初始 profile 和带 append 头的 guidance，创建失败复用名册删除入口回滚。
- 名册删除经同一仓库 API 提交配置删除；目录删除后中断的重试也能完成提交。身份编辑、提升和其他 Agent 的配置不受影响。
- 初始化、删除、旧 guidance 修复和合并共用 main 写锁，明确路径的 `commit --only` 保留其他暂存及未暂存改动。
- 自进化服务打开时，识别仍有名册及 Space 协调者成员记录的未跟踪 `context/system.md` 并纳入版本管理，保留正文并补合法 append 头；合并前补查。未知、已跟踪、符号链接和疑似无效头文件保留给用户处理。
- 删除“所有 Agent 删除都当作应用删除”的合并前猜测；未知改动继续拒绝合并。
- 评审补充旧版已删身份的遗留配置：仅当身份文件及配置目录均不存在，且 main 中全部已跟踪配置都精确为未暂存删除（` D`）时，按文件集合提交删除；与未跟踪 guidance 混合时也能恢复。部分删除、身份仍在、目录仍在或任何暂存改动继续拒绝。
- 新增真实 git 回归及提交、审批、检查、构建、合并的集成测试，验证新旧 guidance 均进入最终批准产物。同步名册设计和相关包说明。

### 🧠 Design Intent (Why)

Agent 配置是 Harness 仓库事实，身份和 Space 服务不应直接改 main 检出目录。只在 merge 前补提交还会让旧 guidance 缺席已构建的候选，因此服务打开时先修复，后续 worktree 同步和构建才能包含它。修复只针对已知应用写入形状，不接纳用户的其他文件。

### Validation

- 失败测试证明原路径未提交 guidance；旧局部及已提升成员都被 sync 拦截。
- 额外失败测试证明过晚修复导致候选产物缺 guidance，以及删除中断后的重试遗漏提交；相应修复后通过。
- 评审追加红测复现仅旧删除、混合旧 guidance/删除的阻塞，以及精确路径修复缺失；新增 9 个用例验证受限修复和 6 类拒绝边界。
- `harness-repo`、`space`、`roster`、`plugin-manager` 全包测试和类型检查；改动代码 Biome lint；包边界、文档、高频路径及规模覆盖检查通过。
- 评审追加后的四包测试最终共 337 项通过（160/49/15/113），四包类型检查、3 个追加改动文件 lint 及文档检查通过；持锁重建 harness-repo。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：本轮仅自动化验证，未进行 Electron Computer Use；未改动隔离验收现场或启动、重启、终止其进程。真实旧现场修复、私有文本进化及工程师批准由主会话定向复验。
- **遗留**：无未完成代码工作。来源记录缺失、疑似无效头部等无法安全归因的文件保持原样，仍会阻止合并；用户须核对并通过正常修改流程保存所需内容，处理原始未提交文件后重试。

### 📁 Files Modified

- `packages/harness-evolution/harness-repo/src/agent-config.ts`、`src/index.ts`、`src/merge.ts` 及相关 git 测试。
- `packages/space/space/src/service.ts` 及 `src/test/service.test.ts`。
- `packages/space/roster/src/service.ts` 的配置删除入口。
- `packages/harness-evolution/plugin-manager/src/edits.ts` 的仓库打开入口及 `src/test/guidance-commit.test.ts`。
- `packages/space/{space,roster}/package.json`、`pnpm-lock.yaml`、相关包 README 与名册设计文档。
