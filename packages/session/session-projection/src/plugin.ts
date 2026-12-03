import { SessionProjectionRegistry } from "./registry.js";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { ACTSPACE_SERVICE_DEFINITIONS, bindServiceType, provideService, type CordisContext } from "@actspace/cordis-adapter";

export type ProjectionContributor = {
  readonly id: string;
  readonly register: (registry: SessionProjectionRegistry, redact: (text: string, limit?: number) => string) => void;
};

export type ProjectionContributorOptions = { readonly harnessId?: string };

type ContributorRecord = {
  /** The implementation applied to sessions: the newest live holder's, or the last one after every holder left. */
  contributor: ProjectionContributor;
  readonly holders: Map<symbol, { readonly contributor: ProjectionContributor; readonly harnessId: string | undefined }>;
};

export type SessionProjectionService = {
  readonly createRegistry: (accepts?: (event: SessionEventEnvelopeV1) => boolean) => SessionProjectionRegistry;
  /**
   * Add a contributor. A Harness copy passes its `harnessId`: several Harnesses may hold the same contributor id at once,
   * and the id stays registered while any of them does. Without a `harnessId` an id has one holder (the Host's own rows).
   */
  readonly registerContributor: (contributor: ProjectionContributor, options?: ProjectionContributorOptions) => () => void;
  /** Which Harnesses hold each contributor id right now (diagnostics and tests). */
  readonly contributorHolders: () => ReadonlyMap<string, readonly string[]>;
  /**
   * Register every contributor on `registry`. By default this seals the set of ids (a live Session is about to use it);
   * a registry that only reads history passes `{ seal: false }`, so reading summaries at startup does not close the door
   * on Harnesses that mount afterwards. A cached read built before a late id is rebuilt: its state versions differ.
   */
  readonly applyContributors: (registry: SessionProjectionRegistry, redact: (text: string, limit?: number) => string, options?: { readonly seal?: boolean }) => void;
};

export const SESSION_PROJECTION_SERVICE = bindServiceType<SessionProjectionService>(ACTSPACE_SERVICE_DEFINITIONS.sessionProjection);

/**
 * Projection is derived from history, so it does not depend on which Harness is live. Contributors are added by Host rows
 * or by Harness copies (with a `harnessId`); the set of ids is fixed once the first live session is restored (reading history to build summaries does not count), after which
 * Harnesses may only join or leave an id that already exists. An id keeps its last implementation when every holder
 * has left, so a session restored between two Harness generations still projects the same way.
 */
export function createSessionProjectionService(): SessionProjectionService {
  const contributors = new Map<string, ContributorRecord>();
  let sealed = false;
  return Object.freeze({
    createRegistry: (accepts?: (event: SessionEventEnvelopeV1) => boolean) => new SessionProjectionRegistry(accepts),
    registerContributor: (contributor: ProjectionContributor, options: ProjectionContributorOptions = {}) => {
      const existing = contributors.get(contributor.id);
      if (existing === undefined && sealed) throw new Error("Register projection contributors before restoring sessions.");
      if (existing !== undefined && (options.harnessId === undefined || [...existing.holders.values()].some(holder => holder.harnessId === undefined))) {
        throw new Error(`Duplicate projection contributor ${contributor.id}.`);
      }
      const record = existing ?? { contributor, holders: new Map() };
      const token = Symbol(contributor.id);
      record.holders.set(token, { contributor, harnessId: options.harnessId });
      record.contributor = contributor;
      contributors.set(contributor.id, record);
      return () => {
        if (!record.holders.delete(token)) return;
        const newest = [...record.holders.values()].at(-1);
        if (newest !== undefined) record.contributor = newest.contributor;
        else if (!sealed && contributors.get(contributor.id) === record) contributors.delete(contributor.id);
      };
    },
    contributorHolders: () => new Map([...contributors].map(([id, record]) => [id, [...record.holders.values()].flatMap(holder => holder.harnessId === undefined ? [] : [holder.harnessId])] as const)),
    applyContributors: (registry: SessionProjectionRegistry, redact: (text: string, limit?: number) => string, options: { readonly seal?: boolean } = {}) => {
      if (options.seal !== false) sealed = true;
      for (const record of [...contributors.values()].sort((a, b) => a.contributor.id.localeCompare(b.contributor.id))) record.contributor.register(registry, redact);
    },
  });
}

export function apply(ctx: CordisContext): void {
  const service = createSessionProjectionService();
  provideService(ctx, SESSION_PROJECTION_SERVICE, service);
}
