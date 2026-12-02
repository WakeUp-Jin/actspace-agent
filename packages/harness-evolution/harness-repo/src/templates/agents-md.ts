/**
 * `AGENTS.md` written into the Harness repository when it is created (design V1-04 §7). Only this
 * repository's own rules; the authoritative docs live in the `actspace-docs` skill, which is
 * updated with the app. Kept as a string (not a `.md` file next to the code) so it survives any
 * bundling of this package.
 */
export const REPO_AGENTS_MD = `# ActSpace 自写插件仓库

这个仓库存放 Agent 为 ActSpace 写的插件包。\`main\` 是已批准的版本，启动时加载的就是它。

## 目录

\`\`\`
harness.yml                 启用哪些插件包（按顺序），以及 profile 自己的覆盖
bundles/<包名>/
  package.json              name、version、description、"type": "module"
  patch.yml                 这个包对组合做什么：insert、replace、disable、config
  plugins/<插件文件夹>/
    manifest.json           插件清单（静态数据，Host 只认它）
    plugin.ts               入口，导出 apply(ctx, config)；复制出来的内置插件按 manifest 的 entry
\`\`\`

## 规则

- 只在自己的 worktree 里写文件（\`plugin_edit_start\` 返回的路径）。不要直接改这个仓库的 \`main\`。
- git 操作全部交给 Host：建分支、提交、合并、删除 worktree。不要自己运行 git 命令改这个仓库。
- 提交信息由 Host 生成。你负责把开始修改时的 \`purpose\` 和提交时的 \`summary\` 写清楚：为什么改、改了什么。
- 修改内置插件：开始修改时用 \`copy\` 让 Host 复制源码，不要自己逐个文件抄写。
- 新建的插件包要把包名写进 \`harness.yml\` 的 \`bundles\` 才会启用；用 \`copy\` 复制出来的包 Host 已经写好。
- Harness 工程师（自己定时运行、没有用户在场）提交的是被动修改：\`plugin_edit_submit\` 必须带 \`reason\`（一句话理由）和 \`evidence\`（至少一条依据，每条一句话，尽量带出处会话的 id）。提交之后返回「评估中」，不等审批；评估通过进入「待审核」，由用户在「Harness 自进化」页批准或拒绝。批准后可能「排队」等空闲或重启；批准时发现冲突或检查不过会「过期」，生效步骤失败是「生效失败」，过期和生效失败的修改要么改好重提，要么放弃。评估变差的会退回编辑中，报告会回到这个会话。
- 提出被动修改之前先看 \`harness_inspect\` 的 \`history\`：它返回全部历史，被用户拒绝过的修改不要在没有新依据时再提。
- 用户在场时，只有用户要求新增、修改、删除插件才开始修改；Harness 工程师的运行是用户事先开启的，不在此列。加载 \`actspace-docs\` 不等于获得修改授权。
- 动手前先读 \`actspace-docs\` 这个 skill：插件包格式、能 import 什么、扩展点、生效时机、怎么排查失败都在那里。查事实的顺序是：先 \`harness_inspect\`，再读 \`actspace-docs\` 和内置插件的源码副本，都查不到就说明哪一点没有核实。这个仓库里的说明只是摘要，以 \`actspace-docs\` 为准。
`;
