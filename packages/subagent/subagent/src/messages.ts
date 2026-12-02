import { resolveText } from "./texts.js";
import type { ContextTextGetter } from "@actspace/shared";
import { trimTrailing } from "@actspace/shared";
import { SUBAGENT_RESULT_LIMIT_BYTES, type SubagentActivationStatus } from "@actspace/shared/runtime-v2";

/**
 * Every model-visible text of local subagents, kept in one place: this file is the only copy.
 * Tool descriptions, parameter descriptions, results, notices and the task guidance all come from here;
 * agent-subagent-runtime.md gives the rules behind them, not the wording.
 */

/** Running subagents per main Session, counted across every kind (synchronous and background). */
export const SUBAGENT_CONCURRENCY_LIMIT = 10;
/** A synchronous `agent` call returns after this long and the subagent moves to the background. */
export const SUBAGENT_SYNC_WAIT_MS = 30 * 60 * 1000;
/** An external subagent's call waits this long for the CLI to write its session log (agent-subagent-runtime.md「外部子智能体」). */
export const EXTERNAL_LOG_WAIT_MS = 10_000;
/** One activation runs at most this many steps. */
export const SUBAGENT_MAX_STEPS = 1000;

export const AGENT_TOOL_DESCRIPTION = [
  "Start a subagent: a separate agent with its own context that works on a task you hand it and returns its final answer. Use it as a temporary context window: it does the work, reports, and is done; for more work, start a new one. By default the call waits for the result; several agent calls in one step run in parallel. The transcript file records every step it takes; read it when you need to check how it reached its result instead of trusting the summary alone.",
  "Subagents cannot ask the user for approval: actions that would need approval fail and the subagent reports the failure. When several writing subagents run in parallel, give each a disjoint set of files.",
  "With background: true the call returns at once and you are notified when it finishes; it is then a background task (task_list, task_stop). Use send_message to give a running subagent information it is missing, list_subagent_models to choose a model. At most 10 subagents run at once.",
].join("\n");

export const AGENT_PARAMETERS = Object.freeze({
  description: "A short (3-5 word) label for the task, shown in lists and the UI.",
  prompt: "The complete, self-contained task. The subagent does not see this conversation, so include everything it needs: goal, relevant files, constraints and what to report.",
  agent_preset: "general: all of your tools; it can edit files and run commands. explore: read-only (read_file, list_directory, grep, glob), for searching and reading.",
  background: "false (default) waits for the result; after 30 minutes the call returns and the subagent keeps running in the background. true returns at once and notifies you when it finishes.",
  model: "Model key from list_subagent_models. Omit to use the default subagent model. Match the model to the task: a cheaper, faster model for searching and reading; a stronger model for editing code or work that needs judgment.",
  reasoning_effort: "Reasoning effort id for the chosen model, from list_subagent_models. Omit to use that model's default.",
});

export const AGENT_FORK_DESCRIPTION = "Start a subagent that inherits this conversation: it sees everything up to your last completed step in this turn (not the step that contains this call), with your tools and model, so its first request reuses this conversation's prompt cache. Use it for work that builds on the current context, such as trying an alternative, reviewing what was just done, or a side investigation, without spending this conversation's context on it. Choosing a different model loses the cache. It cannot start subagents of its own. Otherwise it behaves like agent: waits for the result by default (background: true returns at once and notifies you), transcript path returned, done once it answers.";

/** `agent_fork` takes `agent`'s parameters without `agent_preset`; `prompt` and `model` read differently (agent-subagent-runtime.md「工具」). */
export const AGENT_FORK_PARAMETERS = Object.freeze({
  description: AGENT_PARAMETERS.description,
  prompt: "What the forked subagent should do. It already sees this conversation, so state only what is new.",
  background: AGENT_PARAMETERS.background,
  model: "Model key from list_subagent_models. Omit to use the parent's model (keeps the prompt cache).",
  reasoning_effort: AGENT_PARAMETERS.reasoning_effort,
});

/** `agent_codex` / `agent_claude_code` (agent-subagent-runtime.md「外部子智能体」): the same text with the CLI's name. */
export function externalAgentDescription(label: string): string {
  return `Run a task with the local ${label} CLI as a subagent, in this workspace. It runs once and cannot receive messages. It uses ${label}'s own permissions (no approval prompts) and its own model settings. You get its final message and the path of its native session log (JSONL; long lines). By default the call waits for the result; with background: true it returns at once, you are notified when it finishes, and task_stop stops it.`;
}

export function externalAgentParameters(label: string) {
  return Object.freeze({
    description: AGENT_PARAMETERS.description,
    prompt: "The complete, self-contained task. It does not see this conversation.",
    background: AGENT_PARAMETERS.background,
    model: `Model name passed to the ${label} CLI as is. Omit to use the CLI's own default.`,
  });
}

/** An external CLI that could not start at all; nothing was recorded. */
export function externalStartFailed(label: string, error: string): string { return `${label} could not start: ${error}`; }

export const SEND_MESSAGE_DESCRIPTION = [
  "Send a message to a running subagent you started, or, from a subagent, to your parent. It is read at the recipient's next step; a parent that is idle wakes up to read it. Returns at once. A subagent that has finished cannot receive messages; start a new one instead.",
  "Use it to add a fact the subagent is missing or to correct a wrong goal. Do not use it to make a subagent stop, send its result now, or stop reading and start writing. There is no time limit, however the subagent looks; trust it to finish unless it needs guidance or more information.",
].join("\n");
export const SEND_MESSAGE_PARAMETERS = Object.freeze({ agent_id: "The recipient: the agent id of a running subagent you started, or your parent's id." });

export const LIST_SUBAGENT_MODELS_DESCRIPTION = "List the models a subagent can use, with their reasoning efforts. Call it before choosing a model or reasoning effort for agent or agent_fork.";

type StartedText = { readonly agentId: string; readonly description: string; readonly transcriptPath: string; readonly forked?: boolean; readonly external?: string; readonly logMissing?: boolean };

type AgentRelation = "parent" | "child";

export type { AgentRelation };

export function createSubagentMessages(getText?: ContextTextGetter) {
  function unknownModel(key: string): string { return resolveText("message/subagent/unknown-model", { key: key }, getText); }
  function unknownEffort(effort: string, key: string): string { return resolveText("message/subagent/unknown-effort", { effort: effort, key: key }, getText); }
  function blockedTool(name: string): string { return resolveText("message/subagent/blocked-tool", { name: name }, getText); }
  function externalCannotReceive(agentId: string): string { return resolveText("message/subagent/external-cannot-receive", { agentId: agentId }, getText); }
  function unknownAgent(agentId: string): string { return resolveText("message/subagent/unknown-agent", { agentId: agentId }, getText); }
  function agentFinished(agentId: string): string { return resolveText("message/subagent/agent-finished", { agentId: agentId }, getText); }

  function backgroundStarted(input: StartedText): string {
    const what = input.external ? resolveText("message/subagent/background-started", { external: input.external }, getText) : input.forked ? resolveText("message/subagent/background-started-2", {}, getText) : "subagent";
    return [resolveText("message/subagent/background-started-3", { what: what, agentId: input.agentId, description: input.description }, getText), transcriptLine(input), whileRunning(input.external)].join("\n");
  }

  function movedToBackground(input: Omit<StartedText, "forked">): string {
    return [
      resolveText("message/subagent/moved-to-background", { agentId: input.agentId, description: input.description }, getText),
      transcriptLine(input),
      whileRunning(input.external),
    ].join("\n");
  }

  function transcriptLine(input: { readonly transcriptPath: string; readonly logMissing?: boolean }): string {
    return resolveText("message/subagent/transcript-line", { transcriptPath: input.transcriptPath, logMissingNote: input.logMissing ? ` ${(resolveText("message/subagent/log-file-missing", {}, getText))}` : "" }, getText);
  }

  function whileRunning(external: string | undefined): string {
    return external
      ? resolveText("message/subagent/while-running", {}, getText)
      : resolveText("message/subagent/while-running-2", {}, getText);
  }

  /** How one activation ended, as the phrase after `Subagent <id> (<description>)`. */
  function statusPhrase(status: SubagentActivationStatus, error?: string): string {
    switch (status) {
      case "completed": return "finished";
      case "interrupted": return resolveText("message/subagent/status-phrase", {}, getText);
      case "failed": return resolveText("message/subagent/status-phrase-2", { errorSentence: sentence(error) }, getText);
      case "max_steps": return resolveText("message/subagent/status-phrase-3", {}, getText);
      case "lost": return resolveText("message/subagent/status-phrase-4", {}, getText);
    }
  }

  /** `byUser`: the user stopped it from the 子 Agent panel. */
  function syncResult(input: { readonly agentId: string; readonly description: string; readonly transcriptPath: string; readonly logMissing?: boolean; readonly status: SubagentActivationStatus; readonly error?: string; readonly result: string; readonly truncated: boolean; readonly byUser?: boolean }): string {
    const phrase = input.byUser && input.status === "interrupted" ? resolveText("message/subagent/sync-result", {}, getText) : statusPhrase(input.status, input.error);
    return [
      resolveText("message/subagent/sync-result-2", { agentId: input.agentId, description: input.description, phrase: phrase }, getText),
      transcriptLine(input),
      "",
      resultBody(input.result, input.truncated),
    ].join("\n").trimEnd();
  }

  /** The `<summary>` line of a completion notice and of a settle record (agent-subagent-runtime.md「留痕与通知」). A finished subagent takes no more work. */
  function settleSummary(input: { readonly agentId: string; readonly description: string; readonly status: SubagentActivationStatus; readonly error?: string }): string {
    const id = input.agentId;
    switch (input.status) {
      case "completed": return resolveText("message/subagent/settle-summary", { agentId: id }, getText);
      case "interrupted": return resolveText("message/subagent/settle-summary-2", { agentId: id }, getText);
      case "failed": return resolveText("message/subagent/settle-summary-3", { agentId: id, errorSentence: sentence(input.error) }, getText);
      case "max_steps": return resolveText("message/subagent/settle-summary-4", { agentId: id }, getText);
      case "lost": return resolveText("message/subagent/settle-summary-5", { agentId: id, description: input.description }, getText);
    }
  }

  /** A closing message as the notice carries it: the bounded final answer, with the truncation suffix. */
  function closingBody(text: string, truncated: boolean): string { return resultBody(text, truncated); }

  /** What the recipient of `send_message` reads; `relation` is the sender as seen from the recipient. */
  function agentMessage(from: string, relation: AgentRelation, message: string): string {
    return [`<agent_message from="${escapeXml(from)}" relation="${relation}">`, message, "</agent_message>"].join("\n");
  }

  function messageDelivered(agentId: string, recipientRunning: boolean): string {
    return recipientRunning ? resolveText("message/subagent/message-delivered", { agentId: agentId }, getText) : resolveText("message/subagent/message-delivered-2", { agentId: agentId }, getText);
  }

  /** Appended to the first task message of a `local` or fork subagent (agent-subagent-runtime.md「留痕与通知」); `explore` drops the last line. */
  function taskGuidance(transcriptPath: string, preset: "general" | "explore" | "fork"): string {
    return [
      resolveText("message/subagent/task-guidance", { transcriptPath: transcriptPath }, getText),
      resolveText("message/subagent/task-guidance-2", {}, getText),
      ...(preset === "explore" ? [] : [resolveText("message/subagent/task-guidance-3", {}, getText)]),
    ].join("\n");
  }

  /** Cut at a UTF-8 byte budget without splitting a character. */
  function truncateUtf8(text: string, limitBytes = SUBAGENT_RESULT_LIMIT_BYTES): { readonly text: string; readonly truncated: boolean } {
    const bytes = Buffer.from(text, "utf8");
    if (bytes.length <= limitBytes) return { text, truncated: false };
    let end = limitBytes;
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
    return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
  }

  function resultBody(text: string, truncated: boolean): string {
    return truncated ? resolveText("message/subagent/result-body", { text: text, suffix: (resolveText("message/subagent/result-truncated-suffix", {}, getText)) }, getText) : text;
  }

  /** One sentence of an error message, without its own final period (the template adds one). */
  function sentence(error: string | undefined): string {
    const line = (error ?? "").split("\n").map(value => value.trim()).find(Boolean) ?? "unknown error";
    return trimTrailing(line, ".。");
  }

  function escapeXml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  return {
    unknownModel, unknownEffort, blockedTool, externalCannotReceive, unknownAgent, agentFinished, backgroundStarted, movedToBackground, syncResult, settleSummary, closingBody, agentMessage, messageDelivered, taskGuidance, truncateUtf8,
    get SUBAGENT_APPROVAL_UNAVAILABLE() { return resolveText("message/subagent/subagent-approval-unavailable", {}, getText); },
    get SUBAGENT_LIMIT_REACHED() { return resolveText("message/subagent/subagent-limit-reached", { limit: SUBAGENT_CONCURRENCY_LIMIT }, getText); },
    get CANNOT_MESSAGE_SELF() { return resolveText("message/subagent/cannot-message-self", {}, getText); },
    get SIBLING_MESSAGE_BLOCKED() { return resolveText("message/subagent/sibling-message-blocked", {}, getText); },
    get LOG_FILE_MISSING() { return resolveText("message/subagent/log-file-missing", {}, getText); },
    get RESULT_TRUNCATED_SUFFIX() { return resolveText("message/subagent/result-truncated-suffix", {}, getText); },
    get CLOSING_OMITTED_NOTE() { return resolveText("message/subagent/closing-omitted-note", {}, getText); },
  };
}

// Standalone callers and legacy imports retain the original defaults.
export const { unknownModel, unknownEffort, blockedTool, externalCannotReceive, unknownAgent, agentFinished, backgroundStarted, movedToBackground, syncResult, settleSummary, closingBody, agentMessage, messageDelivered, taskGuidance, truncateUtf8, SUBAGENT_APPROVAL_UNAVAILABLE, SUBAGENT_LIMIT_REACHED, CANNOT_MESSAGE_SELF, SIBLING_MESSAGE_BLOCKED, LOG_FILE_MISSING, RESULT_TRUNCATED_SUFFIX, CLOSING_OMITTED_NOTE } = createSubagentMessages();
