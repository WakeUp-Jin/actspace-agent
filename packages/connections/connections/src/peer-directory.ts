import { HostError, isRecord, type PeerIdentity, type PublishedInstance } from "@actspace/shared/host-protocol";
import type { ServerAgentRoster } from "./server-agents.js";
import type { PeerLinks } from "./peers.js";

export type Links = Pick<PeerLinks, "identity" | "online" | "localHostId" | "policy" | "onRequest" | "subscribe" | "request">;

export class PeerDirectory {
  private readonly watching = new Set<string>();
  private readonly revisions = new Map<string, symbol>();
  private stop?: () => void;
  constructor(private peers: Links, private roster: () => ServerAgentRoster | undefined) {}
  start() {
    this.stop = this.roster()?.observe(change => {
      if (change.type === "removed" ? change.agentId.startsWith("agt_peer_") :
        change.agent.server || change.agent.engine || change.agent.scope !== "global") return;
      for (const id of this.watching) void this.peers.request(id, { method: "roster.changed" }).catch(() => {});
    });
  }
  async watch(peer: PeerIdentity) {
    if (peer.direction === "acceptor" && !this.peers.policy(peer.pairingId).calls)
      throw new HostError("FORBIDDEN", "Roster access disabled");
    const roster = this.roster();
    if (!roster) throw new HostError("MISSING_CAPABILITY", "Roster unavailable");
    this.watching.add(peer.pairingId);
    const records = await roster.list({ scope: "published" });
    if (!this.watching.has(peer.pairingId)) throw new HostError("FORBIDDEN", "Subscription closed");
    return records.filter(r => !r.server && !r.engine && r.scope === "global").map(r => ({
      agentId: r.id, name: r.name, avatar: r.avatar, description: r.description, model: r.model, runnable: r.runnable === true,
    }));
  }
  unwatch(id: string) { this.watching.delete(id); }
  async update(peer: PeerIdentity, state: "online" | "offline" | "removed" | "policy" | "refresh") {
    const { hostId, pairingId } = peer;
    if (state === "policy") {
      if (peer.direction === "acceptor") {
        if (!this.peers.policy(pairingId).calls) this.unwatch(pairingId);
        await this.peers.request(pairingId, { method: "roster.changed" });
      }
      return;
    }
    const roster = this.roster();
    if (!roster) return;
    const mark = Symbol();
    this.revisions.set(hostId, mark);
    if (state === "offline" || state === "removed") {
      this.unwatch(pairingId);
      return roster.syncServerAgents(hostId, state === "removed" ? [] : null);
    }
    const rows = await this.peers.request(pairingId, { method: "roster.watch" }).catch(() => null);
    if (this.revisions.get(hostId) !== mark) return;
    const valid = Array.isArray(rows) && rows.every((v): v is PublishedInstance => isRecord(v) &&
      typeof v.agentId === "string" && typeof v.name === "string" && Number.isSafeInteger(v.avatar) &&
      typeof v.description === "string" && typeof v.runnable === "boolean" && (v.model === null || isRecord(v.model)));
    await roster.syncServerAgents(hostId, valid ? rows : null);
  }
  dispose() { this.stop?.(); this.watching.clear(); this.revisions.clear(); }
}
