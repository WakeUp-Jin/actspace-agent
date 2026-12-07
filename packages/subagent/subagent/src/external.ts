import type { SubagentCaller } from "./types.js";

/** The two external subagent kinds (agent-subagent-runtime.md「外部子智能体」); each comes from its own optional plugin. */
export type ExternalSubagentKind = "codex" | "claude-code";

/** A local engine CLI that runs one task as a subagent (Codex, Claude Code). The Host manager schedules it like any subagent and runs it through the engine runner, which owns the process. */
export interface ExternalSubagentBackend {
  readonly kind: ExternalSubagentKind;
  /** `Codex` / `Claude Code`, as the model and the UI read it. */
  readonly label: string;
  /** The tool that starts it: `agent_codex` / `agent_claude_code`. */
  readonly toolName: string;
  available(): Promise<{ readonly ok: true; readonly command: string } | { readonly ok: false; readonly reason: string }>;
}

export type SpawnExternalInput = SubagentCaller & {
  readonly description: string;
  readonly prompt: string;
  readonly background: boolean;
  readonly signal: AbortSignal;
};

/** The first non-empty line of a CLI error, for the `failed` summary (agent-subagent-runtime.md「外部子智能体」). */
export function firstErrorLine(value: unknown): string {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : String(value);
  return text.split("\n").map(line => line.trim()).find(Boolean) ?? "unknown error";
}
