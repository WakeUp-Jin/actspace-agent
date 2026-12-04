import { SessionProjectionRegistry } from "./registry.js";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { ACTSPACE_SERVICE_DEFINITIONS, bindServiceType, provideService, type CordisContext } from "@actspace/cordis-adapter";

export type ProjectionContributor = {
  readonly id: string;
  readonly register: (registry: SessionProjectionRegistry, redact: (text: string, limit?: number) => string) => void;
};

export type ProjectionContributorOptions = { readonly harnessId?: string };

type ContributorRecord = {
  /** The implementation applied to sessions: the oldest live holder's, or the last one after every holder left. */
  contributor: ProjectionContributor;
  readonly holders: Map<symbol, { readonly contributor: ProjectionContributor; readonly harnessId: string | undefined }>;
  /** The id first appeared after the first live Session: an Agent's own projection, dropped again when its last holder leaves. */
  readonly late: boolean;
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

/** What a contributor registers, probed on a throwaway registry: the keys with their state versions. Two holders of one id must agree on it. */
function shapeOf(contributor: ProjectionContributor): string {
  const probe = new SessionProjectionRegistry();
  try { contributor.register(probe, text => text); }
  catch (error) { throw new Error(`Projection contributor ${contributor.id} could not register its projections: ${error instanceof Error ? error.message : String(error)}`); }
  return JSON.stringify(Object.entries(probe.stateVersions).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Projection is derived from history, so it does not depend on which Harness is live. Contributors are added by Host rows
 * or by Harness copies (with a `harnessId`). The first live session (reading history to build summaries does not count)
 * closes the door only on CHANGING an id: a Harness (an Agent's, typically) may still bring a NEW id afterwards, which
 * applies to the Sessions opened or read from then on, and leaves again with its last holder. An id that already exists can
 * be joined and left by any Harness, but only with the same keys and state versions as the implementation in use, which stays
 * the oldest holder's. An id that existed when the door closed keeps its last implementation when every holder has left, so a
 * session restored between two Harness generations still projects the same way. Cached reads see a late id through
 * their state versions, so they are rebuilt, never reused with a missing key.
 */
export function createSessionProjectionService(): SessionProjectionService {
  const contributors = new Map<string, ContributorRecord>();
  let sealed = false;
  return Object.freeze({
    createRegistry: (accepts?: (event: SessionEventEnvelopeV1) => boolean) => new SessionProjectionRegistry(accepts),
    registerContributor: (contributor: ProjectionContributor, options: ProjectionContributorOptions = {}) => {
      const existing = contributors.get(contributor.id);
      if (existing !== undefined && (options.harnessId === undefined || [...existing.holders.values()].some(holder => holder.harnessId === undefined))) {
        throw new Error(`Duplicate projection contributor ${contributor.id}.`);
      }
      if (existing !== undefined) {
        // A different Harness may only join with the definition already in use: a changed key or state version would
        // make cached reads and checkpoints of every Session disagree about this id.
        const incumbent = [...existing.holders.values()][0];
        if (incumbent !== undefined && incumbent.harnessId !== options.harnessId && shapeOf(incumbent.contributor) !== shapeOf(contributor)) {
          throw new Error(`Projection id "${contributor.id}" is already in use by Harness "${incumbent.harnessId}" with different keys or state versions; Harness "${options.harnessId}" cannot change it. Keep the same keys and stateVersion, or register your projection under a new id.`);
        }
      }
      const record: ContributorRecord = existing ?? { contributor, holders: new Map(), late: sealed };
      const token = Symbol(contributor.id);
      // The implementation in use stays the oldest holder's; a newcomer never replaces it while that holder is live.
      if (record.holders.size === 0) record.contributor = contributor;
      record.holders.set(token, { contributor, harnessId: options.harnessId });
      contributors.set(contributor.id, record);
      return () => {
        if (!record.holders.delete(token)) return;
        const oldest = [...record.holders.values()][0];
        if (oldest !== undefined) record.contributor = oldest.contributor;
        else if ((!sealed || record.late) && contributors.get(contributor.id) === record) contributors.delete(contributor.id);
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
