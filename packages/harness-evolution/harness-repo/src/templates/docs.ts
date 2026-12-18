export const RULES_PATH = "docs/REPO_COLLAB_GUIDE.md";

export const REPO_DOCS = {
  [RULES_PATH]: `# 仓库规矩

## 开分支

用 \`plugin_edit_start\` 返回的分支名 \`edit/<key>\` 和 worktree 绝对路径。在插件仓库里运行：

\`\`\`sh
git worktree add -b "edit/<key>" "<worktree>" main
\`\`\`

已有这次改动的 worktree 就接着用。只在自己的 worktree 里改文件和提交。不要改 \`main\`、其他分支或其他 Agent 的目录。

## 修改和提交

- 大的改动先写设计规范。每次都写执行计划。两份文档都放在 \`docs/\` 里，随分支提交，上线后保留。
- 在这次改动对应的 \`agents/<agentId>/\` 下改 \`harness.yml\` 和 \`context/\`。插件包放在 \`bundles/\`，新包要加入对应的启用列表。
- 改内置插件，或改其他 Agent 也在用的包，先用 \`plugin_edit_copy\` 复制一份再改。
- 行为变了，同步改文档。用 \`git diff\` 核对改动，按目的分次 \`git add -- <文件>\`、\`git commit -m "<说明>"\`。说明写清改了什么、为什么改。

## 检查和申请上线

每次改插件后，先提交，再在 worktree 根目录运行 \`./scripts/check.sh\`。配置和文本只检查已提交的内容。修正后先提交，再检查。把验证结果记进计划并提交。

确认 \`git status --short\` 没有输出，再用 \`plugin_edit_submit\` 申请上线。\`summary\` 是标题，只写改了什么，最长 40 个字符。问题和原因写进 \`reason\`。Harness 工程师还要在 \`evidence\` 里列出依据。保留分支和 worktree，等评估和用户批准，不要自己合并到 \`main\`。

申请只包含当时的提交。之后又改了，要重新提交、检查和申请。收到「需要更新」时，在自己的 worktree 运行 \`git merge main\`，解决冲突并完成合并，再跑检查、重新申请。

决定放弃时，用 \`plugin_edit_discard\` 写明原因。不要自行删除分支或 worktree。
`,
  "docs/design-docs/index.md": `# 设计规范索引

改动较大时，先在本目录写 \`<key>.md\`，在下方加上链接和一句话摘要。只改一句工具说明之类的小改动可以跳过。

写清要解决的问题、依据和做法。引用会话和数字时标明出处，说明改动会影响哪些行为、怎样判断有效。不要抄入私密内容。

## 已有设计
`,
  "docs/PLANS_GUIDE.md": `# 执行计划

每次改动都在 worktree 里把 \`docs/exec-plans/templates/execution-plan.md\` 复制到 \`docs/exec-plans/<key>.md\`。用分支名去掉 \`edit/\` 后的部分替换 \`<key>\`。

动手前写目标、步骤和验证方法。有设计规范就附上链接。每做完一步，记下结果。改变做法时写明原因。
`,
  "docs/exec-plans/templates/execution-plan.md": `# <改动名>

## 目标和范围

## 步骤

- [ ] <改什么，怎样验证>

## 验证结果

## 决定和原因
`,
};
