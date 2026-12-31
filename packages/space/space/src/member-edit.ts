import { realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { updateAgentGuidance } from "@actspace/harness-repo";
import {
  DEFAULT_AGENT_ID, isLexicallyInside, isThinkingLevel, SpaceServiceError, type AgentModelRef, type AgentPatch,
  type NewLocalAgentInput, type SpaceMember, type UpdateMemberInput,
} from "@actspace/shared";
import type { SpaceOptions } from "./service.js";
import { sessionFacts } from "./session-state.js";

function invalid(message: string): never {
  throw new SpaceServiceError("INVALID_ARGUMENT", message);
}

/** Only explicit tool selections scan the current usable models. Never scan a session transcript. */
export async function memberModel(options: SpaceOptions, input: Pick<NewLocalAgentInput, "model" | "reasoningEffort">,
  prior: AgentModelRef | null): Promise<AgentModelRef | null> {
  const ref = typeof input.model === "string" ? undefined : input.model ?? prior;
  if (typeof input.model !== "string" && input.reasoningEffort === undefined) return ref ?? null;
  const key = typeof input.model === "string" ? input.model : ref?.model ?? (await options.roster.get(DEFAULT_AGENT_ID))?.model?.model;
  const item = options.models?.().find(model => model.key === key);
  if (!item) invalid("请用 list_subagent_models 查看可用模型，填写完整模型键。");
  const effort = input.reasoningEffort;
  if (effort !== undefined && (!isThinkingLevel(effort) || !item.reasoningEfforts.some(level => level === effort)))
    invalid(`模型 ${key} 不支持推理档位 ${effort}。请用 list_subagent_models 查看可用档位。`);
  if (effort === undefined && prior?.model === item.key) return prior;
  return { model: item.key as AgentModelRef["model"], thinking: effort ?? null,
    ...(prior?.model === key && prior?.connectionId ? { connectionId: prior.connectionId } : {}) };
}

export async function memberDirectory(base: string, input: string): Promise<string> {
  if (!input.trim() || !path.isAbsolute(base)) invalid("请先指定有效的 Space 工作目录。");
  const target = path.resolve(base, input.trim());
  const inside = (root: string, dir: string) => isLexicallyInside(path, root, dir, { includeRoot: true });
  if (inside(base, target)) {
    const [root, dir] = await Promise.all([realpath(base), realpath(target)]).catch(() => []);
    if (root && dir && inside(root, dir) && (await stat(dir)).isDirectory()) return dir;
  }
  invalid("请指定 Space 工作目录内已存在的目录。");
}

export async function editLocalMember(options: SpaceOptions, spaceId: string, base: string, member: SpaceMember, input: UpdateMemberInput) {
  const { agentId, sessionId } = member;
  const prior = await options.roster.get(agentId);
  if (!prior || prior.scope === "global" || !("space" in prior.scope) || prior.scope.space !== spaceId)
    invalid("只能修改本 Space 的局部成员。");
  const { name, description, guidance, workDir } = input;
  const changeModel = input.model !== undefined || input.reasoningEffort !== undefined;
  if (!changeModel && [name, description, guidance, workDir].every(field => field === undefined))
    invalid("请至少填写一个要修改的字段。");
  if (guidance !== undefined && !guidance.trim()) invalid("工作指引不能为空。");
  const patch: AgentPatch = {
    ...(name !== undefined ? { name } : {}), ...(description !== undefined ? { description } : {}),
    ...(changeModel ? { model: await memberModel(options, input, prior.model) } : {}),
  };
  const runtime = options.runtime();
  const session = await runtime.open(sessionId);
  const facts = sessionFacts(session);
  const previous = facts.workspaceRoot || base;
  if (workDir !== undefined && (member.worktree || facts.running || facts.pendingTasks.size || facts.approvals.size))
    throw new SpaceServiceError("CONFLICT", "绑定独立 worktree 或有未完成任务的成员不能切换工作目录。");
  const directory = workDir === undefined ? previous : await memberDirectory(base, workDir);
  const undo: Array<() => Promise<void>> = [];
  try {
    const agent = await options.roster.updateLocal(agentId, spaceId, patch, async () => {
      if (directory !== previous) {
        await runtime.workspace(sessionId, directory);
        undo.push(() => runtime.workspace(sessionId, previous));
      }
      if (guidance !== undefined) undo.push(await updateAgentGuidance(options.dataRoot, agentId, guidance));
      // An explicit session choice overrides the owner's model. Resume following the owner for new tasks.
      if (changeModel) {
        const restore = await runtime.clearModelOverride(session);
        if (restore) undo.push(restore);
      }
    });
    return { agent, workDir: directory };
  } catch (error) {
    const failures: unknown[] = [];
    for (const restore of undo.reverse()) await restore().catch(reason => failures.push(reason));
    if (failures.length) {
      options.onError?.(new AggregateError([error, ...failures]));
      throw new SpaceServiceError("CONFLICT", "更新失败，部分变更无法撤回，请检查成员配置。");
    }
    throw error;
  }
}
