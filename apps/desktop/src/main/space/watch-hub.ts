import { SpaceCallError, type AgentRecord, type AgentsPush, type SpaceDetail, type SpaceListPush, type SpacePush, type SpaceSummary, type Unsubscribe } from "@actspace/shared";
import type { SpaceIpcServices } from "./space-services";

/** 往主窗口发三路推送（`events.agentsChanged` / `spacesChanged` / `spaceChanged`）；窗口不在就丢掉。 */
export type SpaceSender = {
  readonly agents: (push: AgentsPush) => void;
  readonly spaces: (push: SpaceListPush) => void;
  readonly space: (push: SpacePush) => void;
};

export type SpaceWatchHubOptions = {
  /** 当前运行中 Host 的服务；每次现取，Host 重启后是新实例。 */
  readonly services: () => SpaceIpcServices;
  readonly send: SpaceSender;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
};

const unavailable = (what: string): SpaceCallError => new SpaceCallError("UNAVAILABLE", `Harness 还没有启动，现在不能读取${what}。`);

/**
 * 名册、Space 列表、单个 Space 三路实时推送（和资源监控的 watch 同一个思路：调用返回现状，之后只推变化）。
 *
 * - 先在服务上登记监听、再读现状：登记之后的变化不会漏；现状里已经有的变化可能再推一次，接收方按 id 或顺序号幂等处理。
 * - 「想要」和「已绑定」分开：Host 没起来时调用会失败，但「想要」保留，Host 起来（`handleProfileReady`）后自动绑定并推 `resync`，页面重读。
 * - Host 重启：`handleProfileClosing` 先把旧服务上的监听全摘掉；`handleProfileReady` 在新服务上重绑并推 `resync`。
 * - 主窗口重载、崩溃、关闭：`resetAll` 全部退订；页面重新加载后自己再调。
 */
export class SpaceWatchHub {
  #wantAgents = false;
  #wantList = false;
  readonly #wantSpaces = new Set<string>();
  #stopAgents: Unsubscribe | undefined;
  #stopList: Unsubscribe | undefined;
  readonly #stopSpaces = new Map<string, Unsubscribe>();

  constructor(private readonly options: SpaceWatchHubOptions) {}

  async watchAgents(on: boolean): Promise<readonly AgentRecord[]> {
    if (!on) {
      this.#wantAgents = false;
      this.#unbindAgents();
      return [];
    }
    this.#wantAgents = true;
    const roster = this.options.services().roster;
    if (!roster) throw unavailable("名册");
    this.#bindAgents();
    return roster.list();
  }

  async watchList(on: boolean): Promise<readonly SpaceSummary[]> {
    if (!on) {
      this.#wantList = false;
      this.#unbindList();
      return [];
    }
    this.#wantList = true;
    const space = this.options.services().space;
    if (!space) throw unavailable("Space 列表");
    this.#bindList();
    return space.list();
  }

  /** 开始观察一个 Space 并返回它的现状；没有这个 Space 返回 `null`，不留订阅。 */
  async observe(spaceId: string): Promise<SpaceDetail | null> {
    const space = this.options.services().space;
    if (!space) {
      this.#wantSpaces.add(spaceId);
      throw unavailable("Space");
    }
    this.#wantSpaces.add(spaceId);
    try {
      this.#bindSpace(spaceId);
      const detail = await space.get(spaceId);
      if (!detail) this.unobserve(spaceId);
      return detail;
    } catch (error) {
      this.unobserve(spaceId);
      throw error;
    }
  }

  unobserve(spaceId: string): void {
    this.#wantSpaces.delete(spaceId);
    this.#stopSpaces.get(spaceId)?.();
    this.#stopSpaces.delete(spaceId);
  }

  /** Host 启动好（含重启后）：在新服务上重绑所有「想要」的订阅，并让页面重读。 */
  handleProfileReady(): void {
    const services = this.options.services();
    if (this.#wantAgents && services.roster) {
      this.#bindAgents();
      this.#push(() => this.options.send.agents({ type: "resync" }));
    }
    if (this.#wantList && services.space) {
      this.#bindList();
      this.#push(() => this.options.send.spaces({ type: "resync" }));
    }
    if (services.space) {
      for (const spaceId of [...this.#wantSpaces]) {
        try {
          this.#bindSpace(spaceId);
          this.#push(() => this.options.send.space({ spaceId, type: "resync" }));
        } catch (error) {
          this.#log("space observe failed after Host start", error);
        }
      }
    }
  }

  /** Host 即将关闭：旧服务上的监听摘掉（服务马上失效），「想要」保留，等下一个 Host。 */
  handleProfileClosing(): void {
    this.#unbindAgents();
    this.#unbindList();
    for (const stop of this.#stopSpaces.values()) this.#safely(stop);
    this.#stopSpaces.clear();
  }

  /** 主窗口重载、崩溃、关闭：页面订阅随之失效，全部退订。 */
  resetAll(): void {
    this.#wantAgents = false;
    this.#wantList = false;
    this.#wantSpaces.clear();
    this.handleProfileClosing();
  }

  dispose(): void {
    this.resetAll();
  }

  #bindAgents(): void {
    if (this.#stopAgents) return;
    const roster = this.options.services().roster;
    if (!roster) return;
    this.#stopAgents = roster.observe((change) => this.#push(() => this.options.send.agents({ type: "change", change })));
  }

  #bindList(): void {
    if (this.#stopList) return;
    const space = this.options.services().space;
    if (!space) return;
    this.#stopList = space.observeAll((change) => this.#push(() => this.options.send.spaces({ type: "change", change })));
  }

  #bindSpace(spaceId: string): void {
    if (this.#stopSpaces.has(spaceId)) return;
    const space = this.options.services().space;
    if (!space) return;
    this.#stopSpaces.set(spaceId, space.observe(spaceId, (change) => this.#push(() => this.options.send.space({ spaceId, type: "change", change }))));
  }

  #unbindAgents(): void {
    this.#safely(this.#stopAgents);
    this.#stopAgents = undefined;
  }

  #unbindList(): void {
    this.#safely(this.#stopList);
    this.#stopList = undefined;
  }

  #safely(stop: Unsubscribe | undefined): void {
    try { stop?.(); } catch (error) { this.#log("space unsubscribe failed", error); }
  }

  #push(send: () => void): void {
    try { send(); } catch (error) { this.#log("space push failed", error); }
  }

  #log(message: string, error: unknown): void {
    this.options.log?.(message, { error: error instanceof Error ? error.message : String(error) });
  }
}
