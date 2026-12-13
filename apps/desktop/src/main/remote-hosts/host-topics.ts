import type { HostConnection, HostEvent, HostObservation, HostObserveSnapshot } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "../service";

type Topic = { current?: HostObservation<HostObserveSnapshot>; retry?: NodeJS.Timeout };

/** One host-wide stream per connected target, independent of the selected session set. */
export class HostTopics {
  private readonly topics = new Map<string, Topic>();
  private revision = 0;
  private connection = 0;
  constructor(private readonly rpc: DesktopRpc,
    private readonly snapshot: (host: string, value: HostObserveSnapshot) => void,
    private readonly forget: (host: string) => void) {}
  async refresh() {
    const revision = ++this.revision;
    const hosts = await this.rpc.request("hosts.list", {});
    if (this.revision === revision) this.set(hosts);
  }
  set(hosts: readonly HostConnection[]) {
    this.revision++;
    const wanted = new Set(hosts.filter(host => host.state === "connected").map(host => host.hostId));
    for (const [host, topic] of this.topics) if (!wanted.has(host)) {
      this.topics.delete(host);
      clearTimeout(topic.retry);
      if (topic.current) this.release(host, topic.current);
      this.forget(host);
    }
    for (const host of wanted) if (!this.topics.has(host)) {
      const topic: Topic = {};
      this.topics.set(host, topic);
      void this.open(host, topic);
    }
  }
  private release(hostId: string, position: HostObservation<HostObserveSnapshot>) {
    void this.rpc.release(hostId, position, "host.unobserve").catch(() => {});
  }
  private async open(host: string, topic: Topic) {
    try {
      const connection = this.connection;
      const position = await this.rpc.request("host.observe", {}, host);
      if (connection !== this.connection) return;
      if (this.topics.get(host) !== topic) { this.release(host, position); return; }
      topic.current = position;
      this.snapshot(host, position.snapshot);
    } catch {
      if (this.topics.get(host) === topic) topic.retry = setTimeout(() => void this.open(host, topic), 5000);
    }
  }
  owns(host: string, event: HostEvent) {
    const topic = this.topics.get(host), p = topic?.current;
    if (!topic || !p || p.subscriptionId !== event.subscriptionId || p.generation !== event.generation ||
      p.sourceHostId !== host || p.sourceEpoch !== event.sourceEpoch || p.epoch !== event.epoch) return false;
    if (event.value.kind === "resync-required") {
      topic.current = undefined;
      this.release(host, p);
      this.forget(host);
      void this.open(host, topic);
    }
    return true;
  }
  clear() {
    this.connection++;
    this.revision++;
    for (const topic of this.topics.values()) clearTimeout(topic.retry);
    this.topics.clear();
  }
}
