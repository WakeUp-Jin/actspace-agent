import type { ResolvedComposition, HarnessCompatibilityHost } from "@actspace/composition";
import type { Patch } from "@actspace/bundle";
import type { CordisContext } from "@actspace/cordis-adapter";
import type { HarnessMountRequest } from "@actspace/boot";
export type ControlErrorCode = "PREPARE_FAILED" | "INVALID_PATCH" | "ARTIFACT_INVALID" | "CONTRACT_MISMATCH" | "RESTART_REQUIRED" | "BASELINE_CONFLICT" | "CANDIDATE_NOT_READY" | "AUTHORIZATION_REQUIRED" | "AUTHORIZATION_DENIED" | "AUTHORIZATION_EXPIRED" | "REQUEST_CONFLICT" | "STORE_LOCKED" | "DURABILITY_BLOCKED" | "RECOVERY_BLOCKED" | "CLOSED";
export class HarnessControlError extends Error {
  readonly diagnostics: readonly { readonly code: string; readonly entryId?: string; readonly message: string }[];
  constructor(readonly code: ControlErrorCode, message: string, options?: ErrorOptions & { readonly diagnostics?: readonly { readonly code: string; readonly entryId?: string; readonly message: string }[] }) {
    super(message, options); this.name = "HarnessControlError"; this.diagnostics = options?.diagnostics ?? [];
  }
}
export interface SelectionDescription { readonly hostContractDigest: string; readonly composition: ResolvedComposition; readonly artifactIds: readonly string[]; readonly sharedServices: readonly string[] }
export interface AuthorizationRequest {
  readonly harnessId: string; readonly candidateId: string; readonly executionDigest: string;
  readonly expectedRevision: number; readonly activationId: string;
}
export interface AuthorizationDecision extends AuthorizationRequest { readonly actor: string; readonly decisionId: string; readonly expiresAt: number }
export type HarnessAuthorizer = (request: AuthorizationRequest, context: unknown) => Promise<AuthorizationDecision | null>;
export interface SelectionRecord {
  readonly schemaVersion: 1; readonly activationId: string; readonly requestDigest: string;
  readonly harnessId: string; readonly revision: number; readonly previousRevision: number;
  readonly executionDigest: string; readonly description: SelectionDescription;
  readonly authorization: { readonly actor: string; readonly decisionId: string };
  readonly timestamp: string;
}
export interface HarnessPatchRequest { readonly harnessId: string; readonly expectedRevision: number; readonly baseExecutionDigest: string; readonly patch: Patch; readonly artifactIds: readonly string[] }
export interface HarnessControlOptions {
  readonly context: CordisContext; readonly dataRoot: string; readonly artifactRoot: string;
  readonly runtimeId: string; readonly compatibility: HarnessCompatibilityHost;
  readonly sharedServices: readonly string[]; readonly builtin: () => Promise<HarnessMountRequest>;
  /** Host opts into updating its builtin history; custom selections/branches are excluded. */
  readonly upgradePristineBuiltin?: (current: SelectionRecord) => boolean;
  readonly authorize?: HarnessAuthorizer; readonly now?: () => number;
  readonly onDiagnostic?: (error: unknown) => void;
  /** @mode emit: called after durable selection and memory publication. */
  readonly onSelection?: (record: SelectionRecord) => void;
  /**
   * The launcher's choice for this startup (`@actspace/boot` `prepareLaunch`). When set, `main` is
   * built from the built-in Harness plus the selection's `harnessPatch`; a bundle that fails to mount
   * is skipped and recorded, and the stored `main` selection is not replayed. Absent (pinned runs,
   * tests): the stored selection is replayed as before. `skip` lists bundles left out before mounting
   * (plugin-manager `refreshSelection`: rebuild after an app upgrade failed); they are reported and
   * recorded like a bundle that failed to mount.
   */
  readonly launch?: { readonly level: import("@actspace/boot").LaunchLevel; readonly selection?: import("@actspace/boot").StartupSelection; readonly skip?: readonly { readonly bundle: string; readonly message: string }[] };
  /** Host-owned statistics observation of each prepared Harness mount; absent when statistics are off. */
  readonly observeMount?: import("@actspace/boot").HarnessMountObservationFactory;
}

export interface HarnessControlEvents {
  /** @mode emit */
  "harness/selection-updated": (record: SelectionRecord) => void;
}
declare module "@actspace/cordis-adapter" { interface DomainEvents extends HarnessControlEvents {} }

/** What happened to the custom bundles at startup; shown by `harness_inspect` and the plugin page. */
export interface StartupReport {
  readonly level: import("@actspace/boot").LaunchLevel;
  readonly commit?: string;
  /** Bundles left out of `main` this startup, with the error that made them fail. */
  readonly skipped: readonly { readonly bundle: string; readonly message: string; readonly stack?: string; readonly dependsOn?: string }[];
  /** Set when even the profile overrides failed and only the built-in Harness was mounted. */
  readonly builtinOnly?: { readonly message: string; readonly stack?: string };
}

/** Same shape as harness-repo's `EditFailure` for the apply stages. */
export interface ApplyFailure {
  readonly stage: "apply-swap" | "apply-in-place";
  readonly pluginId?: string;
  readonly message: string;
  readonly stack?: string;
  readonly judgement?: string;
  readonly nextStep: string;
}
export type ApplyResult = { readonly ok: true; readonly record: SelectionRecord } | { readonly ok: false; readonly failure: ApplyFailure };
