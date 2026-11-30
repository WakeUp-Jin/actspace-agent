export type AgentErrorCode = "AGENT_CONFLICT" | "AGENT_NOT_FOUND" | "AGENT_SETUP_FAILED" | "TURN_ALREADY_ACTIVE" | "TURN_ABORTED" | "STEP_LIMIT" | "PUBLICATION_FAILED";

export class AgentRuntimeError extends Error {
  override readonly name = "AgentRuntimeError" as const;
  constructor(readonly code: AgentErrorCode, message: string, cause?: unknown) { super(message, { cause }); }
}

/** Recognizes an `AgentRuntimeError` by shape, not class identity (a copied plugin bundles its own class). */
export function isAgentRuntimeError(value: unknown): value is AgentRuntimeError {
  if (value === null || typeof value !== "object") return false;
  const { name, code } = value as { readonly name?: unknown; readonly code?: unknown };
  return name === "AgentRuntimeError" && typeof code === "string";
}
