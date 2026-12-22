import type {
  GrantSelector,
  GrantAccess,
  GrantAction,
  GrantAudience,
  PermissionMode,
  RuntimeJsonValue,
  ScriptCommand,
} from "@actspace/shared/runtime-v2";

export type ToolResource =
  | {
      readonly kind: "file";
      readonly access: "read" | "write" | "delete";
      readonly canonicalPath: string;
      readonly targetKind: "file" | "directory" | "missing";
    }
  | {
      readonly kind: "process";
      readonly access: "execute";
      readonly commandDigest: string;
      readonly cwd: string;
      readonly dynamic: boolean;
      readonly argv?: readonly string[];
      readonly grantPrefix?: readonly string[];
      readonly workspaceRoot?: string;
      readonly noSandbox?: boolean;
      /** Set by Bash when the command is an interpreter running an inline body or a script file. */
      readonly script?: ScriptCommand;
    };

export type ResourceSensitivity =
  | { readonly kind: "normal" }
  | { readonly kind: "once-only"; readonly code: string; readonly reason: string }
  | { readonly kind: "protected"; readonly code: string; readonly reason: string };

export type GlobalBoundaryDecision =
  | { readonly kind: "pass" }
  | { readonly kind: "ask"; readonly reasons: readonly PermissionReason[] }
  | { readonly kind: "deny"; readonly code: string; readonly reason: string };

export type ToolPermissionDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "ask"; readonly reason: string; readonly risk: "low" | "medium" | "high"; readonly reusable?: boolean }
  | { readonly kind: "deny"; readonly code: string; readonly reason: string };

export type PermissionReason = {
  readonly code: string;
  readonly message: string;
  readonly risk: "low" | "medium" | "high";
  readonly reusable: boolean;
};

export type PermissionDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "ask"; readonly reasons: readonly PermissionReason[] }
  | { readonly kind: "deny"; readonly code: string; readonly reason: string };

export type ResourceExtractionContext = {
  readonly sessionId?: string;
  /** The mode the call is admitted under; a change before execution re-admits the call. */
  readonly mode: PermissionMode;
  readonly workspaceRoot: string;
  /** Aborts when the call is cancelled. A contract that waits for something slow stops waiting then. */
  readonly signal?: AbortSignal;
  canonicalizeFile(path: string, access: "read" | "write" | "delete"): Promise<Extract<ToolResource, { kind: "file" }>>;
};

export type ToolPermissionContext = {
  readonly mode: PermissionMode;
  readonly workspaceRoot: string;
  readonly hostCapabilities: readonly string[];
};

export type ToolPermissionContract = {
  readonly grantAudience?: GrantAudience;
  extractResources(
    args: Readonly<Record<string, RuntimeJsonValue>>,
    context: ResourceExtractionContext,
  ): readonly ToolResource[] | Promise<readonly ToolResource[]>;
  evaluate(
    args: Readonly<Record<string, RuntimeJsonValue>>,
    resources: readonly ToolResource[],
    context: ToolPermissionContext,
  ): ToolPermissionDecision | Promise<ToolPermissionDecision>;
  suggestGrants?(
    args: Readonly<Record<string, RuntimeJsonValue>>,
    resources: readonly ToolResource[],
    context: ToolPermissionContext,
  ): readonly ToolGrantSuggestion[] | Promise<readonly ToolGrantSuggestion[]>;
};

export type ToolGrantSuggestion = {
  readonly action: GrantAction;
  readonly access: GrantAccess;
  readonly selector: GrantSelector;
  readonly label: string;
};

export type OnceApproval = {
  readonly kind: "once";
  readonly requestId: string;
  readonly callId: string;
  readonly sessionId: string;
  readonly agentRunId: string;
  readonly pluginId: string;
  readonly toolName: string;
  readonly definitionDigest: string;
  readonly normalizedArgsDigest: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  consumedAt?: string;
};
