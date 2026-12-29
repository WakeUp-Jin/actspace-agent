/** Wire-safe facts. Native handles, frame credentials, pixels and typed text never belong here. */
const actions = [
  "screenshot", "wait", "click", "move", "scroll", "drag",
  "type", "key", "guide", "preview", "say", "answer", "draw", "list_frames", "recall_frame",
] as const;
export type ComputerUseActionName = typeof actions[number];

export type ComputerUseSystemPermission = "accessibility" | "screenRecording";
export type ComputerUseSystemPermissions = Readonly<Record<ComputerUseSystemPermission, boolean>>;

export type DesktopComputerUsePermissions = ComputerUseSystemPermissions & { readonly recovery?: "changed" | "adhoc" };
export type ComputerUseResetScope = ComputerUseSystemPermission | "both";
export type ComputerUseResetResult = { reset: ComputerUseSystemPermission[]; failed: ComputerUseSystemPermission[] };

/** Returned only to the desktop that initiated this run. No target identifiers on the wire. */
export type ComputerUseApplicationRequest = {
  readonly name: string;
  readonly purpose: string;
  readonly windows: readonly string[];
  readonly alreadyAllowed: boolean;
  readonly needsOpen?: true;
  /** An unmarked needsOpen is an older Host's launch-only request. */
  readonly openAndControl?: true;
  readonly afterOpen?: true;
  /** Informational only. The Host retains the exact input and window. */
  readonly direct?: { readonly action: "click" | "drag" | "scroll" | "key" | "type"; readonly canGuide: boolean };
};

export type ComputerUseMode = "background" | "foreground";

export function isComputerUseMode(value: unknown): value is ComputerUseMode {
  return value === "background" || value === "foreground";
}

const deliveries = [
  "not_sent", "sent", "unknown",
] as const;
export type ComputerUseDelivery = typeof deliveries[number];

const pauseReasons = [
  "paused", "focus_lost", "occluded", "geometry_changed", "invalid_geometry", "background_unavailable", "target_in_use",
] as const;

/** Pauses invalidate the frame and cancel the operation but retain the same picker grant. */
export function isComputerUsePauseReason(code: unknown): code is typeof pauseReasons[number] {
  return pauseReasons.some(reason => reason === code);
}

const codes = [
  "unsupported", "disabled", "forbidden", "vision_required", "busy", "screen_denied",
  "input_denied", "cancelled", "emergency_stop", "not_selected", ...pauseReasons,
  "application_changed", "application_not_found", "window_unavailable", "target_lost", "invalid_action", "out_of_bounds",
  "stale_frame", "input_focus_required", "timeout", "disconnected", "capture_failed", "input_failed", "frame_unavailable",
  "image_limit", "feedback_unavailable",
] as const;
export type ComputerUseErrorCode = typeof codes[number];

export function isComputerUseErrorCode(value: unknown): value is ComputerUseErrorCode {
  return codes.some(code => code === value);
}

/** Only the controlling session sees the target. Waiting means the first live observation is pending. */
export type ComputerUseState =
  | { readonly status: "idle" | "unavailable" | "busy"; readonly reason?: ComputerUseErrorCode }
  | { readonly status: "selecting" }
  | { readonly status: "waiting" | "active"; readonly title: string; readonly mode: ComputerUseMode }
  | { readonly status: "paused"; readonly title: string; readonly mode: ComputerUseMode; readonly reason: ComputerUseErrorCode };

/** The public renderer projection for computer_use. A historical image never confers input authority. */
export type ComputerUseToolPreview = {
  readonly action: ComputerUseActionName;
  readonly delivery: ComputerUseDelivery;
  readonly code?: ComputerUseErrorCode;
  readonly frame?: {
    readonly frameId: string;
    readonly capturedAt: string;
    readonly width: number;
    readonly height: number;
    readonly artifactId: string;
    readonly historical: boolean;
  };
};

export const COMPUTER_USE_RENDERER_ID = "actspace.computer-use/frame" as const;

function shape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}

function id(value: unknown): boolean {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function dimension(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 4096;
}

export function isComputerUseToolPreview(value: unknown): value is ComputerUseToolPreview {
  if (!shape(value, ["action", "delivery", "frame", "code"]) ||
      !actions.some(action => action === value.action) || !deliveries.some(delivery => delivery === value.delivery) ||
      (value.code !== undefined && !isComputerUseErrorCode(value.code))) return false;
  const { frame } = value;
  return frame === undefined || (shape(frame, ["frameId", "artifactId", "width", "height", "capturedAt", "historical"]) &&
    id(frame.frameId) && id(frame.artifactId) && dimension(frame.width) && dimension(frame.height) && typeof frame.historical === "boolean" &&
    typeof frame.capturedAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(frame.capturedAt) && Number.isFinite(Date.parse(frame.capturedAt)));
}
