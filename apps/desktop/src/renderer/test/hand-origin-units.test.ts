import { describe, expect, it } from "vitest";
import type { MessageBlock, RemoteHandView, SessionEvent } from "@actspace/shared";
import type { HostConnection } from "@actspace/shared/host-protocol";
import { connectedSummary, connectionCodeAddress, connectionCodeUrl, extractConnectionCode, hostAddress, modelSummary } from "../components/settings/hosts/host-copy";
import { createHandDirectory, isHandView, resolveServerName } from "../target/hand-directory";
import { runLocationHosts } from "../target/run-location-hosts";
import { blockOrigin, proxyToolOrigin, tagToolOrigins, toolCallIdOf } from "../session/tool-origin";
import { serverTagMode, toolPhaseOf } from "../components/messages/ServerTag";

function view(overrides: Partial<RemoteHandView> = {}): RemoteHandView {
  return { connectionId: "conn-1", hostId: "ubuntu-dev", name: "ubuntu-dev", role: "hand", hand: true, enabled: true, prefix: "ubuntu_dev", toolsState: "ready", tools: [{ name: "bash", proxyName: "ubuntu_dev__bash", status: "ok" }], sandbox: true, modelCount: 0, firstModel: null, canSetModel: false, ...overrides };
}
function host(id: string, state: HostConnection["state"] = "connected"): HostConnection {
  return { id, hostId: id, name: id, state, endpoint: { kind: "wss", url: `wss://${id}.example/host` } };
}
const CODE = "actspace://192.168.1.20:7788/K7QD-M2XP";

describe("host-copy", () => {
  it("从粘贴的文本里取出连接码并解析地址", () => {
    expect(extractConnectionCode(`$ pair\n  ${CODE}  \n`)).toBe(CODE);
    expect(connectionCodeAddress(CODE)).toBe("192.168.1.20:7788");
    expect(connectionCodeAddress("actspace://[::1]:7788/K7QD-M2XP")).toBe("[::1]:7788");
    expect(connectionCodeAddress("actspace://nope")).toBeNull();
    expect(connectionCodeUrl(CODE)).toContain("192.168.1.20:7788");
    expect(connectionCodeUrl("hello")).toBeNull();
  });
  it("地址、模型概述和结果行", () => {
    expect(hostAddress(host("a"))).toBe("a.example");
    expect(hostAddress({ ...host("a"), endpoint: { kind: "ssh", alias: "box", port: 22 } })).toBe("SSH · box:22");
    expect(modelSummary({ modelCount: 1, firstModel: "deepseek-chat" })).toBe("deepseek-chat");
    expect(modelSummary({ modelCount: 2, firstModel: "deepseek-chat" })).toBe("deepseek-chat 等 2 个模型");
    expect(modelSummary({ modelCount: 0, firstModel: null })).toBeNull();
    expect(connectedSummary("ubuntu-dev", view())).toBe("已连接 ubuntu-dev · 手 · 1 个工具");
    expect(connectedSummary("devbox", view({ role: "agent", modelCount: 2, firstModel: "deepseek-chat" }))).toBe("已连接 devbox · Agent · deepseek-chat 等 2 个模型");
    expect(connectedSummary("x", undefined)).toBe("已连接 x");
  });
});

describe("hand directory 与服务器名", () => {
  it("第一个订阅者读一次并订阅事件，最后一个退订后释放", async () => {
    let listener: ((views: RemoteHandView[]) => void) | undefined;
    let released = 0;
    const directory = createHandDirectory({ list: async () => [view()], onChanged: (next) => { listener = next; return () => { released += 1; }; } });
    const changed = vi_fn();
    const stop = directory.subscribe(changed);
    await directory.refresh();
    expect(directory.getSnapshot()).toHaveLength(1);
    listener?.([view(), view({ connectionId: "conn-2", name: "b" })]);
    expect(directory.getSnapshot()).toHaveLength(2);
    stop();
    expect(released).toBe(1);
    expect(directory.getSnapshot()).toHaveLength(0);
  });
  it("按 serverId、代理前缀或名字换成显示名；认不出的没有 serverId 就不算", () => {
    const views = [view(), view({ connectionId: "c2", hostId: "devbox", name: "开发机", prefix: "devbox", role: "agent" })];
    expect(resolveServerName({ serverId: "ubuntu-dev", serverName: "whatever", tool: "bash" }, views)).toBe("ubuntu-dev");
    expect(resolveServerName({ serverId: "", serverName: "devbox", tool: "bash" }, views)).toBe("开发机");
    expect(resolveServerName({ serverId: "", serverName: "ubuntu-dev", tool: "bash" }, views)).toBe("ubuntu-dev");
    expect(resolveServerName({ serverId: "", serverName: "local", tool: "x" }, views)).toBeNull();
    expect(resolveServerName({ serverId: "gone", serverName: "旧服务器", tool: "x" }, views)).toBe("旧服务器");
    expect(isHandView(views[0])).toBe(true);
    expect(isHandView(views[1])).toBe(false);
    expect(isHandView(undefined)).toBe(false);
  });
});

describe("runLocationHosts", () => {
  const hosts = [host("hand"), host("agent"), host("fresh"), host("old")];
  it("过滤掉 describe 或手视图里是手的服务器，没有角色信息的按完整 Agent 处理", () => {
    const result = runLocationHosts(
      hosts,
      { hand: { state: "connected", workspaces: [], models: [], defaultModel: "", role: "hand" }, agent: { state: "connected", workspaces: [], models: [], defaultModel: "m", role: "agent" } },
      [view({ connectionId: "fresh", hostId: "fresh" })],
    );
    expect(result.map((item) => item.id)).toEqual(["agent", "old"]);
  });
  it("describe 的角色优先于手视图；没有手时返回原数组", () => {
    const described = { agent: { state: "connected", workspaces: [], models: [], defaultModel: "m", role: "agent" as const } };
    expect(runLocationHosts([host("agent")], described, [view({ connectionId: "agent", role: "hand" })])).toHaveLength(1);
    expect(runLocationHosts(hosts, {}, [])).toBe(hosts);
  });
});

describe("tool-origin", () => {
  const origin = { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" };
  const events = [{ type: "tool_result", payload: { toolCallId: "call-1", origin } }, { type: "tool_result", payload: { toolCallId: "call-2" } }] as unknown as SessionEvent[];
  const block = (callId: string): MessageBlock => ({ kind: "bash", id: `e-${callId}`, renderKey: `turn:run:tool:${callId}`, createdAt: "t", command: "ls", title: "ls", status: "completed" } as unknown as MessageBlock);
  it("按 toolCallId 把事件里的 origin 挂到块上，其他块不动", () => {
    const blocks = [block("call-1"), block("call-2")];
    const tagged = tagToolOrigins(events, blocks);
    expect(blockOrigin(tagged[0]!)).toEqual(origin);
    expect(blockOrigin(tagged[1]!)).toBeUndefined();
    expect(tagged[1]).toBe(blocks[1]);
    expect(toolCallIdOf(blocks[0]!)).toBe("call-1");
  });
  it("没有远端调用时原样返回同一个数组", () => {
    const blocks = [block("call-2")];
    expect(tagToolOrigins(events, blocks)).toBe(blocks);
  });
  it("代理工具名拆出前缀和原名，没有 `__` 的不算", () => {
    expect(proxyToolOrigin("ubuntu_dev__read_file")).toEqual({ serverId: "", serverName: "ubuntu_dev", tool: "read_file" });
    expect(proxyToolOrigin("read_file")).toBeUndefined();
    expect(proxyToolOrigin("__x")).toBeUndefined();
    expect(proxyToolOrigin("x__")).toBeUndefined();
    expect(blockOrigin({ kind: "tool", id: "t", createdAt: "t", title: "", content: "", toolName: "ubuntu_dev__bash" })).toEqual({ serverId: "", serverName: "ubuntu_dev", tool: "bash" });
  });
});

describe("服务器标签的阶段规则", () => {
  const tool = (status: string, isError = false) => ({ kind: "tool", id: "t", createdAt: "t", title: "", content: "", status, isError }) as unknown as MessageBlock;
  it("执行中和失败显示，完成后淡出，拒绝 / 中止不带，等审批交给审批卡", () => {
    expect(toolPhaseOf(tool("running"))).toBe("running");
    expect(toolPhaseOf(tool("completed"))).toBe("done");
    expect(toolPhaseOf(tool("failed"))).toBe("failed");
    expect(toolPhaseOf(tool("outcome-unknown"))).toBe("failed");
    expect(toolPhaseOf(tool("completed", true))).toBe("failed");
    expect(toolPhaseOf(tool("denied"))).toBe("none");
    expect(toolPhaseOf(tool("aborted"))).toBe("none");
    expect(toolPhaseOf({ ...tool("pending"), approvalRequestId: "r" } as MessageBlock)).toBe("pending");
    expect(serverTagMode("running", false)).toBe("shown");
    expect(serverTagMode("failed", false)).toBe("shown");
    expect(serverTagMode("done", true)).toBe("faded");
    expect(serverTagMode("done", false)).toBe("hidden");
    expect(serverTagMode("none", true)).toBe("hidden");
  });
});

function vi_fn() { return () => undefined; }
