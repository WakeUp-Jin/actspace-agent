import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, vi } from "vitest";
import { PeerCalls } from "@actspace/connections";
import { serverAgentId, type AgentModelRef } from "@actspace/shared";
import type { PeerIdentity, PeerRequest } from "@actspace/shared/host-protocol";
import { createBoardSkeleton } from "@actspace/space-board";
import { fixture } from "./helpers.js";

export const model: AgentModelRef = { model: "openai:gpt-server" as AgentModelRef["model"], thinking: null };
export async function setup(hosts = ["h1", "h2"]) {
  const online = new Set(hosts);
  const identities: PeerIdentity[] = hosts.map(hostId => ({ hostId, pairingId: hostId, direction: "acceptor" }));
  const peers = {
    online: () => identities.filter(p => online.has(p.hostId)),
    identity: (id: string) => identities.find(p => p.pairingId === id),
    localHostId: () => "owner",
    policy: () => ({ calls: true, tools: false, permissionCeiling: "default" as const }),
    subscribe: () => () => {}, onRequest: () => () => {},
    request: async (host: string, p: PeerRequest): Promise<unknown> => {
      if (p.method === "member.capabilities") return { calls: true, memberTools: true, approvals: true, output: true };
      if (p.method === "roster.watch") return [{agentId: "agt_main", runnable: host !== "h2"},{agentId:"agt_two",runnable:true}];
      throw new Error(p.method);
    },
  };
  const root = await mkdtemp(join(tmpdir(), "calls-"));
  let calls = new PeerCalls(root, peers, () => undefined);
  onTestFinished(async () => { await calls.dispose(); await rm(root, { recursive:true, force:true }); });
  const worktrees = { create: vi.fn(async () => ({ status: "failed" as const, message: "no git" })), remove: vi.fn() };
  const board = createBoardSkeleton();
  const f = await fixture({ connections: () => ({ calls, peers }), worktrees: () => worktrees as never,
    board: { ...board, noticeDigest: () => ({version:1, text:"", notices:[]}) } });
  const sync = (host: string, name: string, m: AgentModelRef | null) => f.roster.syncServerAgents(host, [
    { agentId: "agt_main", name, avatar: 1, description: "", model: m, runnable: !!m },
    { agentId: "agt_two", name: "第二实例", avatar: 2, description: "", model, runnable: true },
  ]);
  await sync("h1", "测试服", model);
  await sync("h2", "EV", null);
  return { ...f, get calls() { return calls; }, restart: async () => { await f.service.dispose(); await calls.dispose(); calls = new PeerCalls(root, peers, () => undefined); const next = await f.reopen(); await next.start(); return next; }, peers, sync, worktrees, online,
    agent: (await f.roster.get(serverAgentId("h1")))!,
    hand: (await f.roster.get(serverAgentId("h2")))! };
}
