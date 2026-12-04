import { serviceKey } from "@actspace/cordis-adapter";
import { CONTEXT_TEXTS_HOST_PORT_ID } from "./ids.js";
import type { ContextTextsHostPort } from "./hub.js";
import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";

export { CONTEXT_TEXTS_SERVICE_ID, DEFAULT_CONTEXT_RESIDENT_LIMIT } from "@actspace/shared";
export type {
  ContextTextMode, ContextTextVariables, ContextTextGetter, ContextTextOwner, ContextTextRegistration,
  ParsedContextTextFile, ContextTextFile, ContextTextSkill, ContextTextBundle, ContextTextWarningCode,
  ContextTextWarning, ContextResidentUsage, ContextTextModification, ContextTextContribution,
  ContextTextEntrySummary, ContextTextEntryDetail, ContextTextsSnapshot, ContextTextsService, ContextTextsView, ContextTextsOptions,
} from "@actspace/shared";
export const CONTEXT_TEXTS_SERVICE = serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID);

/** The Host publishes this once; see `hub.ts`. */
export const CONTEXT_TEXTS_HOST_PORT = serviceKey<ContextTextsHostPort>(CONTEXT_TEXTS_HOST_PORT_ID);
