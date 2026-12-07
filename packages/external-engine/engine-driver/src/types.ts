export type EngineId = "claude-code" | "codex";

export interface EngineAvailability {
  readonly available: boolean;
  readonly command?: string;
  readonly reason?: string;
}
export interface EngineModelOption {
  readonly id: string;
  readonly label: string;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
}
export interface EngineStartOptions {
  readonly cwd: string;
  readonly resumeId?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly appendSystemPrompt?: string;
  readonly permission: "ask" | "full-access";
  readonly env?: Readonly<Record<string, string>>;
  readonly autoAllowCommandPrefixes?: readonly string[];
  readonly command?: string;
}
export interface EngineProcess {
  readonly engine: EngineId;
  readonly externalId: string;
  readonly recordPath: string | undefined;
  readonly events: AsyncIterable<EngineEvent>;
  send(text: string): Promise<void>;
  steer(text: string): Promise<void>;
  interrupt(): Promise<void>;
  respond(requestId: string, decision: "allow" | "deny"): Promise<void>;
  close(): Promise<void>;
}
export type EngineEvent =
  | { type: "text-delta"; messageKey: string; delta: string }
  | { type: "assistant-text"; messageKey: string; text: string; thinking?: string }
  | { type: "tool-call"; callId: string; name: string; input: unknown }
  | { type: "tool-result"; callId: string; ok: boolean; output: string }
  | {
      type: "usage";
      model?: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  | {
      type: "approval";
      requestId: string;
      callId?: string;
      kind: "command" | "file-change" | "tool";
      name: string;
      input: unknown;
    }
  | { type: "turn-end"; outcome: "completed" | "interrupted" | "failed"; error?: string };

export class EngineStartError extends Error {
  override readonly name = "EngineStartError";
}
