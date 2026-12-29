/** Browser-safe contract for the Host's text registry. Node helpers live in `@actspace/context-texts`. */
export const CONTEXT_TEXTS_SERVICE_ID = "context.texts" as const;
export const DEFAULT_CONTEXT_RESIDENT_LIMIT = 8000;

export type ContextTextMode = "append" | "replace";
export type ContextTextVariables = Readonly<Record<string, string | number | boolean>>;
export type ContextTextGetter = (id: string, variables?: ContextTextVariables) => string;

/** Missing global rule files are registered with an empty default and `exists: false`. */
export type ContextTextOwner =
  | { readonly kind: "builtin"; readonly pluginId: string; readonly embeddedSkill?: true }
  | { readonly kind: "bundle"; readonly bundle: string }
  | { readonly kind: "user-file"; readonly path: string; readonly exists: boolean };

export type ContextTextRegistration = {
  readonly id: string;
  /** Template text, or the full original file for rules and Skills. */
  readonly text: string;
  readonly variables: readonly string[];
  readonly resident: boolean;
  readonly owner: ContextTextOwner;
  /** Skills hash the entire SKILL.md, but only their description counts toward resident usage. */
  readonly residentText?: string;
};

/** Parsed ordinary context file. Skill frontmatter follows the Skill format instead. */
export type ParsedContextTextFile = { readonly mode: ContextTextMode; readonly base?: string; readonly text: string };
export type ContextTextFile = ParsedContextTextFile & {
  readonly entryId: string;
  /** POSIX path relative to the bundle, including `context/`. */
  readonly path: string;
};

/** A bundle Skill is a whole directory replacement; `text` is the complete SKILL.md, including frontmatter. */
export type ContextTextSkill = {
  readonly entryId: string;
  readonly path: string;
  readonly text: string;
  readonly description: string;
  readonly base?: string;
};

export type ContextTextBundle = {
  readonly name: string;
  /** Absolute artifact bundle directory at mount time; previews may omit it. Skill asset paths resolve from here. */
  readonly root?: string;
  /** Position in harness.yml, independent of registration/mount order. */
  readonly order: number;
  readonly files: readonly ContextTextFile[];
  readonly skills?: readonly ContextTextSkill[];
};

export type ContextTextWarningCode =
  | "stale-base" | "user-content-changed" | "missing-entry"
  | "unknown-variable" | "missing-variable" | "invalid-file" | "replace-conflict" | "resident-limit";

export type ContextTextWarning = {
  readonly code: ContextTextWarningCode;
  readonly message: string;
  readonly entryId?: string;
  readonly bundle?: string;
  readonly path?: string;
};

/** `used` is the bundles' net resident-length change, not total prompt length; shorter replacements can make it negative. */
export type ContextResidentUsage = { readonly used: number; readonly limit: number };
export type ContextTextModification = {
  readonly bundle: string;
  readonly mode: ContextTextMode | "skill-add" | "skill-replace";
};

export type ContextTextContribution = ContextTextModification & {
  readonly path: string;
  readonly text: string;
  readonly base?: string;
  /** Inactive overrides remain inspectable, with their warning. */
  readonly active: boolean;
};

export type ContextTextEntrySummary = {
  readonly id: string;
  readonly owner: ContextTextOwner;
  readonly resident: boolean;
  readonly defaultLength: number;
  readonly residentDelta: number;
  readonly appendedBy: readonly string[];
  readonly replacedBy?: string;
  readonly warnings: readonly ContextTextWarning[];
};

export type ContextTextEntryDetail = ContextTextEntrySummary & {
  readonly defaultText: string;
  /** sha256 of the entire default text, first 12 lowercase hex digits. Absent for bundle additions with no default. */
  readonly defaultDigest?: string;
  readonly variables: readonly string[];
  /** Final template before runtime variables are substituted. */
  readonly finalText: string;
  readonly contributions: readonly ContextTextContribution[];
};

export type ContextTextsSnapshot = {
  readonly version: number;
  readonly entries: readonly ContextTextEntrySummary[];
  /** Original bundle inputs let submit validation preview replacement/removal of one bundle. */
  readonly bundles: readonly ContextTextBundle[];
  readonly resident: ContextResidentUsage;
  /** Includes skipped files whose target entry is absent, so they cannot appear on an entry. */
  readonly warnings: readonly ContextTextWarning[];
};

export type ContextTextsOptions = { readonly residentLimit?: number; readonly warnings?: readonly ContextTextWarning[] };

export interface ContextTextsView {
  /** Synchronous lookup of precomputed text plus rendering, proportional only to this entry's text. Unknown ids throw. */
  get(id: string, variables?: ContextTextVariables): string;
  list(prefix?: string): readonly ContextTextEntrySummary[];
  entry(id: string): ContextTextEntryDetail | undefined;
  snapshot(): ContextTextsSnapshot;
}

export interface ContextTextsService extends ContextTextsView {
  /** Latest live registration for an id wins. Disposal withdraws only that call, restoring the latest remaining registration. */
  register(entry: ContextTextRegistration): () => void;
  /** Latest live batch supplies all bundles/limit atomically; disposal restores the latest remaining batch, never removing a newer one. */
  registerBundles(bundles: readonly ContextTextBundle[], options?: ContextTextsOptions): () => void;
  /** Uses the live merge rules against these candidate bundles, without changing live state or notifying subscribers. */
  preview(bundles: readonly ContextTextBundle[], options?: ContextTextsOptions): ContextTextsView;
  /** Called after a visible change; snapshot().version is monotonic. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}
