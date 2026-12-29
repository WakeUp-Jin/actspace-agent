import { isComputerUseMode, type ComputerUseMode, type ComputerUseSystemPermission } from "../computer-use";
import { hasSessionLocatorPrefix } from "../session-locator";

/** Native targets stay in the Host. Decisions can only refer to a pending request and one of its rows. */
export type ComputerUseSessionInput = { readonly sessionId: string };
export type ComputerUseSelectInput = ComputerUseSessionInput & { readonly mode?: ComputerUseMode };
export type ComputerUsePermissionsInput = { readonly request?: ComputerUseSystemPermission };
export type ComputerUseResetApplicationsInput = Readonly<Record<string, never>>;
export type ComputerUseApplicationRequestInput = ComputerUseSessionInput & { readonly requestId: string };
export type ComputerUseDecideApplicationInput = ComputerUseApplicationRequestInput & {
  readonly decision: "always" | "choose" | "deny" | "open" | "direct-once" | "guide";
  readonly windowIndex?: number;
};

function isInput(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length <= 128 && !!id.trim() && !id.includes("\0");
}

function hasSession(value: unknown): value is ComputerUseSessionInput {
  return isInput(value) && Object.hasOwn(value, "sessionId") && validId(value.sessionId) && !hasSessionLocatorPrefix(value.sessionId);
}

export function isComputerUseSessionInput(value: unknown): value is ComputerUseSessionInput {
  return hasSession(value) && Object.keys(value).length === 1;
}

export function isComputerUseSelectInput(value: unknown): value is ComputerUseSelectInput {
  if (!hasSession(value)) return false;
  if (!("mode" in value)) return Object.keys(value).length === 1;
  return Object.hasOwn(value, "mode") && Object.keys(value).length === 2 && isComputerUseMode(value.mode);
}

export function isComputerUsePermissionsInput(value: unknown): value is ComputerUsePermissionsInput {
  if (!isInput(value)) return false;
  if (!("request" in value)) return Object.keys(value).length === 0;
  return Object.hasOwn(value, "request") && Object.keys(value).length === 1 &&
    (value.request === "accessibility" || value.request === "screenRecording");
}

export function isComputerUseResetApplicationsInput(value: unknown): value is ComputerUseResetApplicationsInput {
  return isInput(value) && Object.keys(value).length === 0;
}

function hasRequest(value: unknown): value is ComputerUseApplicationRequestInput {
  return hasSession(value) && "requestId" in value && Object.hasOwn(value, "requestId") && validId(value.requestId);
}

export function isComputerUseApplicationRequestInput(value: unknown): value is ComputerUseApplicationRequestInput {
  return hasRequest(value) && Object.keys(value).length === 2;
}

// Only the desktop transport can forward a one-shot launch to an older Host.
// The current Host still rejects "open" and never turns it into a lasting grant.
export function isComputerUseDesktopDecision(value: unknown): value is ComputerUseDecideApplicationInput {
  if (isComputerUseDecideApplicationInput(value)) return true;
  return hasRequest(value) && "decision" in value && Object.hasOwn(value, "decision") &&
    value.decision === "open" && Object.keys(value).length === 3;
}

export function isComputerUseDecideApplicationInput(value: unknown): value is ComputerUseDecideApplicationInput {
  if (!hasRequest(value) || !("decision" in value) || !Object.hasOwn(value, "decision")) return false;
  if (value.decision === "direct-once" || value.decision === "guide") return Object.keys(value).length === 3 && !("windowIndex" in value);
  if (value.decision !== "always" && value.decision !== "choose" && value.decision !== "deny") return false;
  if (!("windowIndex" in value)) return Object.keys(value).length === 3;
  const index = value.windowIndex;
  return Object.hasOwn(value, "windowIndex") && Object.keys(value).length === 4 &&
    typeof index === "number" && Number.isInteger(index) && index >= 0 && index < 32;
}
