import { isComputerUseMode, type ComputerUseMode } from "../computer-use";

/** Session identity only. The native picker is the sole source of window identity. */
export type ComputerUseSessionInput = { readonly sessionId: string };
export type ComputerUseSelectInput = ComputerUseSessionInput & { readonly mode?: ComputerUseMode };

function hasSession(value: unknown): value is ComputerUseSessionInput {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "sessionId")) return false;
  const { sessionId } = value as Record<string, unknown>;
  return typeof sessionId === "string" && sessionId.length <= 128 && !!sessionId.trim() && !sessionId.includes("\0");
}

export function isComputerUseSessionInput(value: unknown): value is ComputerUseSessionInput {
  return hasSession(value) && Object.keys(value).length === 1;
}

export function isComputerUseSelectInput(value: unknown): value is ComputerUseSelectInput {
  if (!hasSession(value)) return false;
  if (!("mode" in value)) return Object.keys(value).length === 1;
  return Object.hasOwn(value, "mode") && Object.keys(value).length === 2 && isComputerUseMode(value.mode);
}
