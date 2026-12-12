import { DEFAULT_AGENT_ID, type SpaceChange, type SpaceDetail, type SpaceListChange, type SpaceSummary } from "@actspace/shared";
import type { RemoteHandDirectory } from "./hand-directory.js";

export type ServerAgentRoster = Pick<import("@actspace/shared").RosterService, "list" | "observe"> & {
  syncServerAgents(
    hostId: string,
    items: readonly import("@actspace/shared/host-protocol").PublishedInstance[] | null,
  ): Promise<void>;
};

export type ServerAgentSpaces = {
  list(): Promise<readonly SpaceSummary[]>;
  get(spaceId: string): Promise<SpaceDetail | null>;
  observe(spaceId: string, listener: (change: SpaceChange) => void): () => void;
  observeAll(listener: (change: SpaceListChange) => void): () => void;
};
export type ServerAgentServices = { readonly roster?: ServerAgentRoster; readonly space?: ServerAgentSpaces };

export class HandSpaces {
  readonly #handSpaces = new Map<string, Set<string>>();
  readonly #watches = new Map<string, { stop: () => void; pairings: Set<string> }>();
  #stopList?: () => void;
  constructor(
    private services: () => ServerAgentServices,
    private directory: RemoteHandDirectory,
  ) {}
  handSpacesOf(pairingId: string): readonly string[] {
    return [...(this.#handSpaces.get(pairingId) ?? [])];
  }
  profileReady() {
    const space = this.services().space;
    if (!space || this.#stopList) return;
    // Subscribe first. Never let an older list or detail overwrite a live membership change.
    let loading = true;
    const changed = new Set<string>();
    const stop = space.observeAll(change => {
      const id = change.type === "removed" ? change.id : change.summary.id;
      if (loading) changed.add(id);
      if (change.type === "removed" || change.summary.state !== "active") this.#remove(id);
      else this.#watch(space, id);
    });
    this.#stopList = stop;
    void space.list().then(rows => {
      if (this.#stopList !== stop) return;
      for (const row of rows) {
        if (!changed.has(row.id) && row.state === "active") this.#watch(space, row.id);
      }
    }).catch(() => {}).finally(() => { loading = false; changed.clear(); });
  }
  dispose() {
    this.#stopList?.();
    this.#stopList = undefined;
    for (const { stop } of this.#watches.values()) stop();
    this.#watches.clear();
    this.#handSpaces.clear();
  }

  #remove(id: string) {
    const watch = this.#watches.get(id);
    if (!watch) return;
    this.#replace(id, []);
    this.#watches.delete(id);
    watch.stop();
  }

  #watch(space: ServerAgentSpaces, id: string) {
    if (this.#watches.has(id)) return;
    let updated = false;
    const stop = space.observe(id, change => {
      if (change.type === "members-changed") {
        updated = true;
        this.#replace(id, change.members);
      } else if (change.type === "space-changed" && change.space.state !== "active") this.#remove(id);
    });
    const watch = { stop, pairings: new Set<string>() };
    this.#watches.set(id, watch);
    void space.get(id).then(detail => {
      if (!updated && this.#watches.get(id) === watch && detail?.space.state === "active") this.#replace(id, detail.members);
    }).catch(() => {});
  }

  #replace(id: string, members: SpaceDetail["members"]) {
    const watch = this.#watches.get(id);
    if (!watch) return;
    const next = new Set<string>();
    for (const member of members) {
      if (member.location !== "server" || member.serverMode !== "hand" || member.address?.agentId !== DEFAULT_AGENT_ID) continue;
      const binding = member.binding;
      if (binding?.agentId === DEFAULT_AGENT_ID && binding.hostId === member.address.hostId && binding.spaceId === id)
        next.add(binding.pairingId);
    }
    if (next.size === watch.pairings.size && [...next].every(key => watch.pairings.has(key))) return;
    for (const key of watch.pairings) {
      const spaces = this.#handSpaces.get(key);
      spaces?.delete(id);
      if (!spaces?.size) this.#handSpaces.delete(key);
    }
    for (const key of next) {
      const spaces = this.#handSpaces.get(key) ?? new Set<string>();
      spaces.add(id);
      this.#handSpaces.set(key, spaces);
    }
    watch.pairings = next;
    this.directory.touch();
  }
}
