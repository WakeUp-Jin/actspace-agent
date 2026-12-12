import { DEFAULT_AGENT_ID, type SpaceDetail, type SpaceSummary } from "@actspace/shared";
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
  observe(spaceId: string, listener: (change: { readonly type: string }) => void): () => void;
  observeAll(listener: (change: { readonly type: string }) => void): () => void;
};
export type ServerAgentServices = { readonly roster?: ServerAgentRoster; readonly space?: ServerAgentSpaces };

export class HandSpaces {
  readonly #handSpaces = new Map<string, ReadonlySet<string>>();
  #spaceWatchers: Array<() => void> = [];
  #profileReady = false;
  #queue = Promise.resolve();
  constructor(
    private services: () => ServerAgentServices,
    private directory: RemoteHandDirectory,
  ) {}
  handSpacesOf(hostId: string): readonly string[] {
    return [...(this.#handSpaces.get(hostId) ?? [])];
  }
  profileReady() {
    if (this.#profileReady) return;
    this.#profileReady = true;
    this.#enqueue(() => this.#refreshHandSpaces());
  }
  dispose() {
    this.#profileReady = false;
    this.#unwatchSpaces();
  }
  #enqueue(task: () => Promise<void>) {
    this.#queue = this.#queue.then(task).catch(() => {});
  }
  #unwatchSpaces(): void {
    for (const stop of this.#spaceWatchers.splice(0)) {
      try {
        stop();
      } catch {
        /* the service is gone */
      }
    }
  }

  /** 重读每个 Space 的成员，找出把服务器当手用的；变了就让手的目录推一次变化。 */
  async #refreshHandSpaces(): Promise<void> {
    const space = this.services().space;
    if (space === undefined || !this.#profileReady) return;
    const next = new Map<string, Set<string>>();
    const summaries = await space.list();
    for (const summary of summaries) {
      if (summary.state !== "active") continue;
      const detail = await space.get(summary.id).catch(() => null);
      for (const member of detail?.members ?? []) {
        if (member.location !== "server" || member.serverMode !== "hand") continue;
        if (member.address?.agentId !== DEFAULT_AGENT_ID) continue;
        const hostId = member.address.hostId;
        if (hostId === null) continue;
        let spaces = next.get(hostId);
        if (spaces === undefined) {
          spaces = new Set();
          next.set(hostId, spaces);
        }
        spaces.add(summary.id);
      }
    }
    if (!this.#profileReady) return;
    const changed = !sameIndex(this.#handSpaces, next);
    this.#handSpaces.clear();
    for (const [hostId, spaces] of next) this.#handSpaces.set(hostId, spaces);
    this.#watchSpaces(space, summaries);
    if (changed) this.directory.touch();
  }

  #watchSpaces(space: ServerAgentSpaces, summaries: readonly SpaceSummary[]): void {
    this.#unwatchSpaces();
    const refresh = () => this.#enqueue(() => this.#refreshHandSpaces());
    this.#spaceWatchers.push(space.observeAll(refresh));
    for (const summary of summaries)
      this.#spaceWatchers.push(
        space.observe(summary.id, (change) => {
          if (change.type === "members-changed" || change.type === "space-changed") refresh();
        }),
      );
  }
}

function sameIndex(a: ReadonlyMap<string, ReadonlySet<string>>, b: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  if (a.size !== b.size) return false;
  for (const [hostId, spaces] of a) {
    const other = b.get(hostId);
    if (other === undefined || other.size !== spaces.size || [...spaces].some((id) => !other.has(id))) return false;
  }
  return true;
}
