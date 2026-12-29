import { isComputerUseErrorCode, type ComputerUseActionName, type ComputerUseDelivery, type ComputerUseErrorCode, type ComputerUseMode } from "@actspace/shared";

export { isComputerUseMode, isComputerUsePauseReason } from "@actspace/shared";
export type {
  ComputerUseActionName, ComputerUseDelivery, ComputerUseErrorCode, ComputerUseMode, ComputerUseState, ComputerUseToolPreview,
  ComputerUseSystemPermission, ComputerUseSystemPermissions,
} from "@actspace/shared";

export const COMPUTER_USE_PLUGIN_ID = "actspace.computer-use";
export const COMPUTER_USE_HOST_PORT_ID = "actspace.host.tools.computer-use";
export const COMPUTER_USE_CAPABILITY = "computer-use";
export const COMPUTER_USE_TOOL = "computer_use";
export const COMPUTER_USE_LIMITS = Object.freeze({
  images: 3, pageSize: 20, maxPageSize: 50, imageBytes: 5 * 1024 * 1024, imageEdge: 4096,
  captionLength: 80, textLength: 2000, scrollPixels: 2000, waitMs: 5000, handoffMs: 15_000,
});
export const COMPUTER_USE_KEYS = Object.freeze([
  "Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
  "Home", "End", "PageUp", "PageDown", "Shift+Tab", "Command+A", "Command+Z", "Command+Shift+Z",
] as const);

export type ComputerUsePoint = { readonly x: number; readonly y: number };
export type ComputerUseGeometry = ComputerUsePoint & { readonly width: number; readonly height: number };
export type ComputerUseKey = typeof COMPUTER_USE_KEYS[number];

/** Coordinates are image pixels on the tool side and global logical points on the provider side. */
export type ComputerUseInput =
  | ({ readonly action: "click"; readonly button?: "left" | "right"; readonly count?: 1 | 2 } & ComputerUsePoint)
  | ({ readonly action: "move" } & ComputerUsePoint)
  | ({ readonly action: "scroll"; readonly deltaX: number; readonly deltaY: number } & ComputerUsePoint)
  | { readonly action: "drag"; readonly from: ComputerUsePoint; readonly to: ComputerUsePoint }
  | { readonly action: "type"; readonly text: string }
  | { readonly action: "key"; readonly key: ComputerUseKey };

export const COMPUTER_USE_ACTIVITIES = ["search", "search_music", "navigate", "read", "playback"] as const;
export type ComputerUseActivity = typeof COMPUTER_USE_ACTIVITIES[number];

export type ComputerUseLiveAction =
  | { readonly action: "screenshot"; readonly application?: string; readonly bringToFront?: boolean; readonly purpose?: string; readonly caption?: string; readonly activity?: ComputerUseActivity }
  | { readonly action: "wait"; readonly ms: number }
  | ({ readonly action: "guide"; readonly frameId: string } & ComputerUsePoint)
  | ({ readonly action: "preview"; readonly frameId: string } & ComputerUsePoint)
  | (ComputerUseInput & { readonly frameId: string; readonly requestDirect?: true });

export type ComputerUseMark = ComputerUsePoint & {
  readonly kind: "circle" | "box" | "arrow" | "step" | "label" | "hint";
  readonly x2?: number;
  readonly y2?: number;
  readonly number?: number;
  readonly label?: string;
};

/** Pure presentation. Never a capture, input, guide or direct approval. */
export type ComputerUseFeedback = { readonly frameId: string } & (
  | { readonly action: "say"; readonly text: string; readonly x?: number; readonly y?: number }
  | { readonly action: "answer"; readonly text: string; readonly marks?: readonly ComputerUseMark[] }
  | { readonly action: "draw"; readonly marks: readonly ComputerUseMark[] }
);

export type ComputerUseAction = ComputerUseLiveAction | ComputerUseFeedback
  | { readonly action: "list_frames"; readonly cursor?: string; readonly limit?: number }
  | { readonly action: "recall_frame"; readonly frameId: string };

export type ComputerUseImage = {
  readonly width: number;
  readonly height: number;
  readonly mediaType: "image/png";
  readonly bytes: Uint8Array;
};

/** Local image sampling hint for the current action only. Never confirms delivery or success. */
export type ComputerUseVisualChange = "unchanged" | "settled" | "changing";

export type ComputerUseCapture = ComputerUseImage & {
  /** Desktop session controls remain available while the target overlay is hidden. */
  readonly overlayHidden?: true;
  /** No independent feedback channel. Observation only. */
  readonly occluded?: true;
  readonly visual?: ComputerUseVisualChange;
  /** Private, lifetime-specific window identity. Must be unchanged since selection. */
  readonly identity: string;
  readonly geometry: ComputerUseGeometry;
  /** No crop, window shadows, inset, border or unrelated display pixels in the image. */
  readonly wholeWindow: true;
};

export type ComputerUseProviderEvent =
  | "focus_lost" | "occluded" | "geometry_changed" | "target_lost" | "emergency_stop"
  | "background_unavailable" | "target_in_use" | "paused"
  | "screen_denied" | "input_denied" | "timeout" | "disconnected";

/** Throw only a safe code. A send() failure without explicit delivery is treated as unknown. */
export class ComputerUseProviderError extends Error {
  /** Recreate only the public facts. Separate plugin copies do not share a constructor. */
  static from(error: unknown): ComputerUseProviderError | undefined {
    if (!(error instanceof Error) || !("code" in error) || !isComputerUseErrorCode(error.code)) return;
    const delivery = "delivery" in error ? error.delivery : undefined;
    if (delivery !== undefined && delivery !== "sent" && delivery !== "not_sent" && delivery !== "unknown") return;
    return new ComputerUseProviderError(error.code, delivery);
  }
  constructor(readonly code: ComputerUseErrorCode, readonly delivery?: ComputerUseDelivery) {
    super(code);
  }
}

export interface ComputerUseTarget {
  readonly identity: string;
  readonly title: string;
  /** The mode acknowledged by the provider, fixed until close(). */
  readonly mode: ComputerUseMode;
  /** Foreground handoff is allowed only for the first observation and explicit user resume. */
  /** After a send, the provider waits for a bounded visual observation before returning. */
  capture(input: {
    readonly signal: AbortSignal;
    readonly waitForForegroundMs: number;
    readonly caption?: string;
    readonly activity?: ComputerUseActivity;
    readonly expected?: ComputerUseGeometry;
  }): Promise<ComputerUseCapture>;
  /** Verify identity, geometry and safe delivery in the selected mode immediately before dispatch. */
  send(input: {
    readonly signal: AbortSignal;
    readonly expected: ComputerUseGeometry;
    readonly action: ComputerUseInput;
  }): Promise<void>;
  /** These operations never use the independent input path, including with older helpers. */
  feedback?(input: { signal: AbortSignal; expected: ComputerUseGeometry; feedback: ComputerUseFeedback }): Promise<void>;
  present?(input: { signal: AbortSignal; expected: ComputerUseGeometry; kind: "guide" | "preview"; point: ComputerUsePoint }): Promise<void>;
  /** Preparing an action must never dispatch it. Only a fresh Host decision can commit. */
  prepareDirect?(input: Parameters<ComputerUseTarget["send"]>[0]): Promise<{
    readonly canGuide: boolean;
    commit(choice: "direct-once" | "guide"): Promise<void>;
  }>;
  /** Only helpers with an interactive control bar can park a tool call during takeover. */
  resume?(): void;
  /** Best-effort pause notification, including when no operation is pending. Retains the grant. */
  suspend?(reason?: ComputerUseErrorCode): void;
  /** Independent of any pending operation. Release held inputs and the cross-process lock before resolving. */
  close(): Promise<void>;
}

/** The Host keeps native identities private. A new request must resolve live windows again. */
export type ComputerUseApplication = {
  readonly needsOpen?: true;
  readonly id: string;
  readonly name: string;
  readonly windows: readonly { readonly id: string; readonly title: string }[];
};
export type ComputerUseBinding = { readonly applicationId: string; readonly windowId: string };

export interface ComputerUseProvider {
  permissions?(request?: import("@actspace/shared").ComputerUseSystemPermission): Promise<import("@actspace/shared").ComputerUseSystemPermissions>;
  openApplication?(application: string, applicationId: string, signal: AbortSignal, bringToFront?: boolean): Promise<ComputerUseApplication>;
  resolveApplication?(application: string, signal: AbortSignal): Promise<ComputerUseApplication>;
  /** Acquire the same exclusive desktop lock across Host installations before opening the system picker. */
  select(input: {
    readonly target?: ComputerUseBinding;
    readonly bringToFront?: true;
    /** Granted only by the owning local desktop. Never accepted from a tool call. */
    readonly sessionFeedback?: true;
    readonly mode: ComputerUseMode;
    readonly signal: AbortSignal;
    readonly onEvent: (event: ComputerUseProviderEvent) => void;
    readonly onResume?: () => void;
  }): Promise<ComputerUseTarget>;
}

export type ComputerUseFrame = ComputerUseImage & {
  readonly overlayHidden?: true;
  readonly occluded?: true;
  readonly visual?: ComputerUseVisualChange;
  readonly frameId: string;
  readonly capturedAt: string;
};

/** Bounded, session-owned journal fact. No text, pixels, window identity or native geometry. */
export type ComputerUseFrameRecord = Pick<ComputerUseFrame, "frameId" | "capturedAt" | "width" | "height"> & {
  readonly sessionId: string;
  readonly callId: string;
  readonly action: ComputerUseLiveAction["action"];
  readonly delivery: "sent" | "not_sent";
  readonly artifact: {
    readonly artifactId: string;
    readonly mediaType: string;
    readonly size: number;
    readonly sha256: string;
  };
};

export type ComputerUseResult =
  | { readonly ok: true; readonly delivery: "sent" | "not_sent"; readonly frame: ComputerUseFrame; readonly interrupted?: ComputerUseDelivery; readonly refreshed?: true; readonly guided?: true }
  | { readonly ok: false; readonly delivery: ComputerUseDelivery; readonly code: ComputerUseErrorCode; readonly retryable: boolean };

/** Supplied by Tool Runtime, never by model arguments. Host resolves the active local run itself. */
export type ComputerUseCaller = {
  readonly sessionId: string;
  readonly agentRunId: string;
  readonly callId: string;
  readonly signal: AbortSignal;
};

/** The Harness sees this narrow surface, never the picker, target, or controller. */
export interface ComputerUseHostPort {
  /** Includes current model capability and policy, independent of live window selection. */
  check(caller: ComputerUseCaller, action: ComputerUseActionName): ComputerUseErrorCode | undefined;
  feedback?(caller: ComputerUseCaller, feedback: ComputerUseFeedback): Promise<ComputerUseErrorCode | undefined>;
  execute(caller: ComputerUseCaller, action: ComputerUseLiveAction): Promise<ComputerUseResult>;
  /** Verify the original call's artifact ownership and integrity after looking up a visible journal fact. */
  verifyArtifact(caller: ComputerUseCaller, record: ComputerUseFrameRecord): Promise<boolean>;
}
