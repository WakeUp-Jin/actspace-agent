import type {
  ContextTextGetter,
  ContextTextVariables,
  ContextTextRegistration,
  SpaceSessionContext,
} from "@actspace/shared";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";

/** Drafts for batch I. */
export const DRAFTS = {
  coordinator:
    "你是这个 Space 的负责人。理解目标、拆分任务并交给合适的成员，跟进结果，向用户汇报。没有合适成员时可以加入或新建成员。",
  worker: "你是 Space 的成员。按工作指引完成任务，可以用 message_agents 联系其他成员或协调 Agent。",
  message_agents:
    "给当前 Space 的一个或几个成员发消息。to 使用成员 id、唯一名字，或 coordinator（协调 Agent）。送达即返回，不等待回复。",
  add_member:
    "仅协调 Agent 可用。从名册加入全局 Agent，或给出 name、description、guidance 新建局部 Agent。两种方式选一种。",
  suggest_keep: "仅协调 Agent 可用。向用户提议留下一个局部 Agent；同一个 Agent 只问一次。",
  context: "Space: {{name}}\n说明：{{instructions}}\n成员：\n{{members}}{{workspace}}",
  /** Only a Worker in its own git worktree sees this line (the second and later Workers of a git-repo Space). */
  worktree:
    "\n工作目录：你在独立的 git 工作树 {{path}} 里工作，分支 {{branch}}（基于 {{baseBranch}}）。同一个 Space 的其他成员各有自己的工作树，互不干扰；改动要靠 git 合并回去。",
} as const;
export function textId(name: keyof typeof DRAFTS): string {
  return name === "context"
    ? "message/space/context"
    : name === "worktree"
      ? "message/space/worktree"
      : name === "coordinator" || name === "worker"
      ? `system/space/${name}`
      : `tool/${name}/description`;
}
export const TEXTS = Object.entries(DRAFTS).map(([name, text]) => ({
  id: textId(name as keyof typeof DRAFTS),
  text,
  variables:
    name === "context"
      ? ["name", "instructions", "members", "workspace"]
      : name === "worktree"
        ? ["path", "branch", "baseBranch"]
        : [],
  resident: name !== "context" && name !== "worktree",
  owner: { kind: "builtin" as const, pluginId: TOOL_SPACE_PLUGIN_ID },
})) satisfies readonly ContextTextRegistration[];
export function resolveText(
  name: keyof typeof DRAFTS,
  variables: ContextTextVariables = {},
  getText?: ContextTextGetter,
): string {
  if (getText) return getText(textId(name), variables);
  return DRAFTS[name].replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    Object.hasOwn(variables, key) ? String(variables[key]) : "",
  );
}
export function renderSpaceContext(info: SpaceSessionContext, getText?: ContextTextGetter): string {
  return resolveText(
    "context",
    {
      name: info.spaceName,
      instructions: info.instructions,
      members: info.members
        .map((m) => `- ${m.agentId}: ${m.name} · ${m.description}${m.local ? " · 局部" : ""}`)
        .join("\n"),
      workspace: info.worktree
        ? resolveText(
            "worktree",
            { path: info.worktree.path, branch: info.worktree.branch, baseBranch: info.worktree.baseBranch },
            getText,
          )
        : "",
    },
    getText,
  );
}
