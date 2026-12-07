import type { RemoteHandView, RemoteHandSetEnabledInput, RemoteHandToolView } from "@actspace/shared";
import { parseConnectionCode, type HostConnection, type HostRole } from "@actspace/shared/host-protocol";
import type { DesktopBridge } from "@actspace/shared/desktop-bridge";
import type { MockClock } from "./clock";
import type { MockDb } from "./mock-db";

/**
 * 「Agent 服务器」页的有状态 mock：每个连接一份手 / Agent 视图。
 * 连接来自 `db.hosts`；角色、工具、是否启用放在这里，由场景用 `seedHand` 写入，没写的连接按完整 Agent 处理。
 */

export type MockHandSeed = {
  role: HostRole;
  enabled?: boolean;
  prefix?: string;
  /** 服务器上的原工具名；手默认全部可用。 */
  tools?: readonly string[];
  /** 不能交给模型的工具（名字太长或不合法）。 */
  unavailable?: Readonly<Record<string, "too-long" | "invalid-name">>;
  sandbox?: boolean;
  modelCount?: number;
  firstModel?: string;
  /** 服务器支持从桌面端配模型（`capabilities.setModel`）；默认支持，旧服务器写 false。 */
  canSetModel?: boolean;
};

const states = new WeakMap<MockDb, Map<string, MockHandSeed>>();

function stateOf(db: MockDb): Map<string, MockHandSeed> {
  let state = states.get(db);
  if (!state) states.set(db, (state = new Map()));
  return state;
}

/** 给 `db.hosts` 里的某个连接（按 connectionId）写入手 / Agent 信息。 */
export function seedHand(db: MockDb, connectionId: string, seed: MockHandSeed): void {
  stateOf(db).set(connectionId, seed);
}

export const MOCK_HAND_TOOLS = [
  "read_file", "write_file", "edit_file", "list_directory", "glob", "grep", "bash", "bash_output", "kill_shell",
  "web_fetch", "git_status", "git_diff", "docker_ps", "systemctl_status",
] as const;

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "host";

function viewOf(db: MockDb, host: HostConnection): RemoteHandView {
  const seed = stateOf(db).get(host.id);
  const role: HostRole = seed?.role ?? "agent";
  const prefix = seed?.prefix ?? slug(host.hostId);
  const connected = host.state === "connected";
  const names = seed?.tools ?? [];
  const tools: RemoteHandToolView[] = names.map((name) => ({
    name,
    proxyName: `${prefix}__${name}`,
    status: seed?.unavailable?.[name] ?? "ok",
  }));
  return {
    connectionId: host.id,
    hostId: host.hostId,
    name: host.name,
    role: connected || seed ? role : null,
    hand: role === "hand" || tools.length > 0,
    enabled: seed?.enabled ?? role === "hand",
    prefix,
    toolsState: !connected ? "none" : tools.length > 0 ? "ready" : "none",
    tools: connected ? tools : [],
    sandbox: connected && seed ? seed.sandbox ?? true : null,
    modelCount: role === "agent" ? seed?.modelCount ?? 1 : 0,
    firstModel: role === "agent" ? seed?.firstModel ?? "deepseek-chat" : null,
    canSetModel: seed?.canSetModel ?? true,
  };
}

/** 改完服务器的模型：`model` 为 null 回到「手」，否则变成配了这个模型的 Agent。 */
export function setHandModel(db: MockDb, connectionId: string, model: string | null): void {
  const seed = stateOf(db).get(connectionId);
  stateOf(db).set(connectionId, model === null
    ? { ...seed, role: "hand", enabled: true, tools: seed?.tools ?? MOCK_HAND_TOOLS.slice(0, 9), modelCount: 0, firstModel: undefined }
    : { ...seed, role: "agent", modelCount: 1, firstModel: model });
}

export function mockHandViews(db: MockDb): RemoteHandView[] {
  return db.hosts.map((host) => viewOf(db, host));
}

/** `host.describe` 的结果：手没有模型，完整 Agent 有。 */
export function mockHostDescription(db: MockDb, hostId: string) {
  const host = db.hosts.find((item) => item.hostId === hostId);
  if (!host) throw new Error(`Unknown mock host: ${hostId}`);
  const view = viewOf(db, host);
  const models = view.role === "agent" ? [{ id: "deepseek-chat", name: view.firstModel ?? "deepseek-chat" }] : [];
  return {
    state: host.state,
    workspaces: view.role === "agent" ? [{ id: "ws-home", name: "home", path: "/home/dev" }] : [],
    models,
    defaultModel: models[0]?.id ?? "",
    role: view.role ?? undefined,
  };
}

export function emitMockHands(clock: MockClock): void {
  clock.emit("hostHandsChanged", mockHandViews(clock.db));
}

export function createHandsMock(clock: MockClock): Pick<DesktopBridge["hosts"], "handList" | "setHandEnabled" | "addByCode"> {
  const { db } = clock;
  const emit = () => clock.emit("hostHandsChanged", mockHandViews(db));
  return {
    handList: async () => mockHandViews(db),
    setHandEnabled: async ({ connectionId, enabled }: RemoteHandSetEnabledInput) => {
      const seed = stateOf(db).get(connectionId);
      const host = db.hosts.find((item) => item.id === connectionId);
      if (!host) throw new Error("没有这个服务器");
      stateOf(db).set(connectionId, { role: "agent", ...seed, enabled });
      emit();
    },
    addByCode: async ({ code, address }) => {
      const parsed = parseConnectionCode(code);
      if (parsed === null) throw new Error("Invalid connection code");
      const id = db.nextId("conn");
      // 直连码用「改用的地址」换掉主机；SSH 码开隧道到别名，名字就是别名。
      const host: HostConnection = parsed.kind === "ssh" ? {
        id,
        hostId: `${slug(parsed.alias)}-${id}`,
        name: parsed.alias,
        endpoint: { kind: "ssh", alias: parsed.alias, port: parsed.port },
        state: "connected",
      } : {
        id,
        hostId: `${slug(address || parsed.host)}-${id}`,
        name: address || parsed.host,
        endpoint: { kind: "wss", url: `ws://${address || parsed.host}:${parsed.port}/host` },
        state: "connected",
      };
      db.hosts = [...db.hosts, host];
      seedHand(db, id, { role: "hand", enabled: true, tools: MOCK_HAND_TOOLS.slice(0, 9), sandbox: true });
      clock.emit("hostsChanged", db.hosts);
      emit();
      return host;
    },
  };
}
