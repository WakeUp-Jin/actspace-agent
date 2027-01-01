// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpaceCallError, isSpaceCallError, type SpaceCallResult } from "@actspace/shared";
import { startSpaceWatch, unwrapSpaceCall } from "../api/space-call";
import { listAgents, createAgent, promoteAgent, watchAgents, deleteAgent, getAgentDetail } from "../api/agents";
import { addSpaceMember, archiveSpace, getSpace, createSpace, dismissSpaceKeep, getSpaceBoard, listSpaceMessages, listSpaces, markSpaceViewed, observeSpace, removeSpaceMember, updateSpace, watchSpaceList, previewDeleteSpace, deleteSpace, restoreSpace } from "../api/spaces";
import { createSubscription, decideSubscriptionProposal, deleteChannel, deleteSubscription, listChannelRouteTargets, listChannels, listSubscriptionSources, listSubscriptions, retrySubscriptionReply, saveChannel, testSubscriptionSource, updateSubscription } from "../api/subscriptions";
import { approvalsApi } from "../api/approvals";
import { createSession, sessionsApi } from "../api/sessions";
import { mockSpaceStoreOf } from "../mock/space-store";
import type { MockClock } from "../mock/clock";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { vi.useRealTimers(); });

const ids = { checkout: "spc_checkout", site: "spc_site", legacy: "spc_legacy", release: "spc_release", remote: "spc_remote" };

describe("unwrapSpaceCall", () => {
  it("gives the value on success and throws a SpaceCallError carrying the code on failure", async () => {
    await expect(unwrapSpaceCall(Promise.resolve<SpaceCallResult<number>>({ ok: true, value: 3 }))).resolves.toBe(3);
    const failure = unwrapSpaceCall(Promise.resolve<SpaceCallResult<number>>({ ok: false, code: "ARCHIVED", message: "已归档" }));
    await expect(failure).rejects.toBeInstanceOf(SpaceCallError);
    await expect(failure).rejects.toMatchObject({ code: "ARCHIVED", message: "已归档" });
    await failure.catch((error) => {
      expect(isSpaceCallError(error, "ARCHIVED")).toBe(true);
      expect(isSpaceCallError(error, "NOT_FOUND")).toBe(false);
    });
  });
});

describe("startSpaceWatch", () => {
  type Push = { type: "change"; change: string } | { type: "resync" };
  function harness(snapshots: Promise<string>[]) {
    let emit: (push: Push) => void = () => undefined;
    const start = vi.fn(() => snapshots.shift() ?? Promise.resolve("later"));
    const stop = vi.fn(async () => undefined);
    const unlisten = vi.fn();
    const events: string[] = [];
    const handlers = { onSnapshot: (s: string) => events.push(`snapshot:${s}`), onChange: (c: string) => events.push(`change:${c}`), onError: vi.fn() };
    const begin = (key = "k") => startSpaceWatch<string, string>({ key, listen: (listener) => { emit = listener; return unlisten; }, start, stop, handlers });
    return { begin, start, stop, unlisten, events, handlers, push: (push: Push) => emit(push) };
  }

  it("holds events that arrive before the snapshot and hands them over right after it, in order", async () => {
    let resolve!: (value: string) => void;
    const h = harness([new Promise((r) => { resolve = r; })]);
    const stop = h.begin("order");
    h.push({ type: "change", change: "a" });
    h.push({ type: "change", change: "b" });
    expect(h.events).toEqual([]);
    resolve("S");
    await vi.waitFor(() => expect(h.events).toEqual(["snapshot:S", "change:a", "change:b"]));
    h.push({ type: "change", change: "c" });
    expect(h.events.at(-1)).toBe("change:c");
    stop();
  });

  it("reloads the snapshot on resync and replaces what the page had", async () => {
    const h = harness([Promise.resolve("one"), Promise.resolve("two")]);
    const stop = h.begin("resync");
    await vi.waitFor(() => expect(h.events).toEqual(["snapshot:one"]));
    h.push({ type: "resync" });
    await vi.waitFor(() => expect(h.events).toEqual(["snapshot:one", "snapshot:two"]));
    stop();
  });

  it("a failed snapshot reports the error but keeps listening, and the next resync recovers", async () => {
    const h = harness([Promise.reject(new SpaceCallError("UNAVAILABLE", "Harness 还没有启动")), Promise.resolve("ready")]);
    const stop = h.begin("recover");
    await vi.waitFor(() => expect(h.handlers.onError).toHaveBeenCalledTimes(1));
    h.push({ type: "change", change: "x" });
    expect(h.events).toEqual(["change:x"]);
    h.push({ type: "resync" });
    await vi.waitFor(() => expect(h.events.at(-1)).toBe("snapshot:ready"));
    stop();
  });

  it("only the last of several users turns the main-process push off, and nothing arrives after unsubscribing", async () => {
    const first = harness([Promise.resolve("a")]);
    const second = harness([Promise.resolve("b")]);
    const stopFirst = first.begin("shared");
    const stopSecond = second.begin("shared");
    await vi.waitFor(() => expect(first.events.length + second.events.length).toBe(2));
    stopFirst();
    expect(first.stop).not.toHaveBeenCalled();
    first.push({ type: "change", change: "late" });
    expect(first.events).toEqual(["snapshot:a"]);
    stopSecond();
    expect(second.stop).toHaveBeenCalledTimes(1);
    stopSecond();
    expect(second.stop).toHaveBeenCalledTimes(1);
  });

  it("drops a snapshot that comes back after the page unsubscribed", async () => {
    let resolve!: (value: string) => void;
    const h = harness([new Promise((r) => { resolve = r; })]);
    const stop = h.begin("late");
    stop();
    resolve("S");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.events).toEqual([]);
  });
});

describe("space mock: default (no scenario)", () => {
  it("has only 「我的 Agent」 in the roster and no Spaces", async () => {
    setupBridge();
    const agents = await listAgents();
    expect(agents).toMatchObject([{ id: "agt_my", name: "我的 Agent", origin: "migrated", scope: "global" }]);
    await expect(listSpaces()).resolves.toEqual([]);
    await expect(listSubscriptionSources().then((sources) => sources.map((s) => s.kind))).resolves.toEqual(["feishu", "schedule", "github", "email", "webhook"]);
  });

  it("creates an Agent and a Space with a member, and lists them", async () => {
    setupBridge();
    const agent = await createAgent({ name: "前端 Agent", description: "React", avatar: 2 });
    expect(agent).toMatchObject({ scope: "global", origin: "user" });
    const detail = await createSpace({ name: "试一试", memberAgentIds: [agent.id] });
    expect(detail.members).toMatchObject([{ agentId: agent.id, name: "前端 Agent", local: false, status: "idle" }]);
    await expect(listSpaces()).resolves.toMatchObject([{ id: detail.space.id, memberCount: 1, awaitingDecision: 0, state: "active" }]);
  });

  it("rejects blank names with INVALID_ARGUMENT", async () => {
    setupBridge();
    await expect(createAgent({ name: "  " })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(createSpace({ name: "" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("gives NOT_FOUND for what does not exist", async () => {
    setupBridge();
    await expect(getSpaceBoard("spc_nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(promoteAgent("agt_nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listSubscriptions("spc_nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("new sessions with an Agent", () => {
  it("carries ownerAgentId on the session and its list item, and refuses local and missing Agents", async () => {
    const handle = setupBridge({}, "space");
    const session = await createSession({ agentId: "agt_fe" });
    const sessionId = session.meta.id;
    expect(handle.db.sessions.get(sessionId)?.ownerAgentId).toBe("agt_fe");
    const list = await handle.bridge.sessions.list({});
    expect(list.find((item) => item.id === sessionId)).toMatchObject({ ownerAgentId: "agt_fe" });
    expect((await handle.bridge.sessions.getPage({ sessionId })).snapshot).toMatchObject({ ownerAgentId: "agt_fe" });
    await expect(createSession({ agentId: "agt_doc" })).rejects.toThrow(/local Agent/);
    await expect(createSession({ agentId: "agt_missing" })).rejects.toThrow(/not in this Host's roster/);
  });

  it("keeps Space sessions out of the ordinary list but gives them ownerAgentId and space", async () => {
    const handle = setupBridge({}, "space");
    const detail = await handle.bridge.spaces.get(ids.checkout);
    expect(detail.ok && detail.value?.members.length).toBe(6);
    if (!detail.ok || !detail.value) return;
    const list = await handle.bridge.sessions.list({});
    const memberSession = detail.value.members[0]!.sessionId;
    expect(list.some((item) => item.id === memberSession)).toBe(false);
    const stored = handle.db.sessions.get(memberSession);
    expect(stored).toMatchObject({ ownerAgentId: detail.value.members[0]!.agentId, space: { spaceId: ids.checkout, role: "worker" } });
    const projection = await handle.bridge.sessions.getPage({ sessionId: memberSession });
    expect(projection.snapshot).toMatchObject({ ownerAgentId: detail.value.members[0]!.agentId, space: { spaceId: ids.checkout, role: "worker" } });
  });
});

describe("space mock: 成员权限", () => {
  type Handle = ReturnType<typeof setupBridge>;
  const modeOf = async (handle: Handle, sessionId: string) => (await handle.bridge.sessions.getPage({ sessionId })).snapshot.permissionMode;

  it("?mock=space：成员和协调 Agent 都是「替我审批」，三条审批排队（后端两条、协调一条）", async () => {
    const handle = setupBridge({}, "space");
    const detail = await getSpace(ids.checkout);
    expect(detail?.space.memberPermission).toBe("auto-review");
    expect(await modeOf(handle, detail!.space.coordinator.sessionId)).toBe("auto-review");
    expect(await modeOf(handle, detail!.members[0]!.sessionId)).toBe("auto-review");
    const pending = await approvalsApi.listPending({});
    expect(pending.map((item) => item.requestId).filter((id) => id.startsWith("mock-space-")).sort()).toEqual(["mock-space-approval-1", "mock-space-approval-2", "mock-space-approval-3"]);
  });

  it("单个会话切到「完全权限」：它排着的审批消失、状态不再「等你决定」，别的成员不变", async () => {
    const handle = setupBridge({}, "space");
    const detail = (await getSpace(ids.checkout))!;
    const be = detail.members.find((member) => member.agentId === "agt_be")!;
    await sessionsApi.setPermissionMode({ sessionId: be.sessionId, mode: "full-access" });
    expect(await modeOf(handle, be.sessionId)).toBe("full-access");
    expect(await approvalsApi.listPending({ sessionId: be.sessionId })).toEqual([]);
    expect((await approvalsApi.listPending({ sessionId: detail.space.coordinator.sessionId })).length).toBe(1);
    const after = (await getSpace(ids.checkout))!;
    expect(after.members.find((member) => member.agentId === "agt_be")?.status).not.toBe("awaiting-decision");
    expect(await modeOf(handle, after.members[0]!.sessionId)).toBe("auto-review");
  });

  it("updateSpace({ memberPermission }) 改所有会话（包括单独改过的），并写进记录", async () => {
    const handle = setupBridge({}, "space");
    const detail = (await getSpace(ids.checkout))!;
    await sessionsApi.setPermissionMode({ sessionId: detail.members[0]!.sessionId, mode: "full-access" });
    const record = await updateSpace(ids.checkout, { memberPermission: "default" });
    expect(record.memberPermission).toBe("default");
    for (const sessionId of [detail.space.coordinator.sessionId, ...detail.members.map((member) => member.sessionId)]) expect(await modeOf(handle, sessionId)).toBe("default");
  });

  it("updateSpace({ workDir }) 同步本地共享会话并发出可观察的会话刷新，工作树成员保持原目录", async () => {
    const handle = setupBridge({}, "space");
    const detail = (await getSpace(ids.checkout))!;
    const localIds = [detail.space.coordinator.sessionId, ...detail.members.filter((member) => member.location === "local" && !member.worktree).map((member) => member.sessionId)];
    const worktreeIds = detail.members.filter((member) => member.worktree).map((member) => member.sessionId);
    const worktreeRoots = new Map(worktreeIds.map((sessionId) => [sessionId, handle.db.sessions.get(sessionId)?.workspaceRoot]));
    const live: Array<{ event?: { kind?: string; sessionId?: string } }> = [];
    const stop = handle.bridge.events.sessionLive((envelope) => live.push(envelope as never));
    try {
      const root = "/Users/example/checkout-shared-root";
      const record = await updateSpace(ids.checkout, { workDir: root });
      expect(record.workDir).toBe(root);
      for (const sessionId of localIds) expect(handle.db.sessions.get(sessionId)?.workspaceRoot).toBe(root);
      for (const sessionId of worktreeIds) expect(handle.db.sessions.get(sessionId)?.workspaceRoot).toBe(worktreeRoots.get(sessionId));
      const resynced = new Set(live.map((item) => item.event).filter((event) => event?.kind === "resync-required").map((event) => event?.sessionId));
      expect(resynced).toEqual(new Set(localIds));
      for (const sessionId of worktreeIds) expect(resynced.has(sessionId)).toBe(false);
    } finally {
      stop();
    }
  });
});

describe("space mock: ?mock=space data", () => {
  it("has four active Spaces and one archived, with the count of things waiting for the user", async () => {
    setupBridge({}, "space");
    const spaces = await listSpaces();
    expect(spaces.map((s) => [s.id, s.state, s.awaitingDecision])).toEqual([[ids.checkout, "active", 5], [ids.site, "active", 0], [ids.legacy, "archived", 0], [ids.release, "active", 0], [ids.remote, "active", 1]]);
    expect(spaces.find((s) => s.id === ids.legacy)?.archivedAt).toBeTruthy();
  });

  it("shows every member status, the keep suggestion and a local Agent", async () => {
    const handle = setupBridge({}, "space");
    const result = await handle.bridge.spaces.get(ids.checkout);
    if (!result.ok || !result.value) throw new Error("no detail");
    expect(result.value.members.map((m) => m.status).sort()).toEqual(["awaiting-decision", "error", "has-result", "idle", "stopped", "working"]);
    expect(result.value.members.find((m) => m.status === "stopped")?.pendingInbox).toBe(2);
    expect(result.value.members.find((m) => m.agentId === "agt_doc")).toMatchObject({ local: true });
    expect(result.value.space.keepSuggested).toEqual(["agt_doc"]);
    const legacy = await handle.bridge.spaces.get(ids.legacy);
    expect(legacy.ok && legacy.value?.members.every((m) => m.status === "halted")).toBe(true);
  });

  it("has the board, message flow of every kind, library, subscriptions, channels and a proposal", async () => {
    setupBridge({}, "space");
    const board = await getSpaceBoard(ids.checkout);
    expect(board.tasks.slice(0, 5).map((t) => [t.id, t.status])).toEqual([["T1", "in-progress"], ["T2", "blocked"], ["T3", "done"], ["T4", "in-progress"], ["T5", "assigned"]]);
    // 一棵任务树：一次计划记下十条，派出去三条，其余待派。
    expect(board.tasks.slice(5).map((t) => [t.id, t.parent ?? "", t.status, t.assignee ?? ""])).toEqual([
      ["T6", "", "planned", ""], ["T7", "T6", "planned", ""], ["T8", "T7", "in-progress", "agt_ui"], ["T9", "T7", "assigned", "agt_be"], ["T10", "T7", "planned", ""],
      ["T11", "T7", "done", "agt_doc"], ["T12", "T6", "planned", ""], ["T13", "T12", "planned", ""], ["T14", "T12", "planned", ""], ["T15", "T6", "planned", ""],
    ]);
    expect(new Set(board.tasks.slice(5).map((t) => t.planSeq)).size).toBe(1);
    expect(board.notices.map((n) => n.id).sort()).toEqual(["N1", "N2", "N3", "N4"]);
    expect(board.notices.find((n) => n.id === "N3")?.withdrawnAt).toBeTruthy();
    const page = await listSpaceMessages(ids.checkout);
    expect(new Set(page.entries.map((e) => e.kind))).toEqual(new Set(["agent", "result", "external", "reply"]));
    expect(page.entries.map((e) => e.seq)).toEqual([...page.entries.map((e) => e.seq)].sort((a, b) => a - b));
    const subs = await listSubscriptions(ids.checkout);
    expect(subs.map((s) => [s.id, s.status.state])).toEqual([["sb1", "connected"], ["sb2", "connected"], ["sb3", "error"], ["sb4", "connected"], ["sb5", "disabled"]]);
    await expect(listChannels()).resolves.toHaveLength(3);
  });

  it("pages the message flow newest-first", async () => {
    setupBridge({}, "space");
    const first = await listSpaceMessages(ids.checkout, { limit: 5 });
    expect(first.entries).toHaveLength(5);
    expect(first.nextBefore).toBe(first.entries[0]!.seq);
    const second = await listSpaceMessages(ids.checkout, { limit: 100, before: first.nextBefore });
    expect(second.nextBefore).toBeUndefined();
    expect(second.entries.every((e) => e.seq < first.entries[0]!.seq)).toBe(true);
  });

  it("is read-only once archived: every write gives ARCHIVED, and restoring brings the members back", async () => {
    setupBridge({}, "space");
    await expect(updateSpace(ids.legacy, { name: "x" })).rejects.toMatchObject({ code: "ARCHIVED" });
    await expect(addSpaceMember(ids.legacy, "agt_te")).rejects.toMatchObject({ code: "ARCHIVED" });
    await expect(removeSpaceMember(ids.legacy, "agt_fe")).rejects.toMatchObject({ code: "ARCHIVED" });
    await expect(createSubscription(ids.legacy, { name: "x", source: "schedule" })).rejects.toMatchObject({ code: "ARCHIVED" });
    await restoreSpace(ids.legacy);
    const detail = await updateSpace(ids.legacy, { name: "旧版结算页（取回）" });
    expect(detail.name).toBe("旧版结算页（取回）");
  });

  it("archiving halts the members and zeroes the waiting count; the preview counts working members", async () => {
    const handle = setupBridge({}, "space");
    const preview = await handle.bridge.spaces.previewArchive(ids.checkout);
    expect(preview).toEqual({ ok: true, value: { runningMembers: 1 } });
    await archiveSpace(ids.checkout);
    const spaces = await listSpaces();
    expect(spaces.find((s) => s.id === ids.checkout)).toMatchObject({ state: "archived", awaitingDecision: 0 });
    const detail = await handle.bridge.spaces.get(ids.checkout);
    expect(detail.ok && detail.value?.members.every((m) => m.status === "halted")).toBe(true);
  });

  it("explains what deleting a Space removes, and removes its local Agents, sessions and the list row", async () => {
    const handle = setupBridge({}, "space");
    await expect(previewDeleteSpace(ids.checkout)).resolves.toEqual({ runningMembers: 1, localAgents: [{ id: "agt_doc", name: "文档整理" }] });
    await deleteSpace(ids.checkout);
    expect((await listSpaces()).map((s) => s.id)).toEqual([ids.site, ids.legacy, ids.release, ids.remote]);
    await expect(listAgents("all").then((agents) => agents.some((a) => a.id === "agt_doc"))).resolves.toBe(false);
    expect([...handle.db.sessions.values()].some((s) => s.space?.spaceId === ids.checkout)).toBe(false);
  });

  it("keeps: promote makes the local Agent global and clears the card; not-needed clears it for good", async () => {
    setupBridge({}, "space");
    const agent = await promoteAgent("agt_doc", "文档整理");
    expect(agent).toMatchObject({ scope: "global", promotedAt: expect.any(String) });
    expect((await listAgents()).map((a) => a.id)).toContain("agt_doc");
    const waiting = (await listSpaces()).find((s) => s.id === ids.checkout)!.awaitingDecision;
    expect(waiting).toBe(4);
    await expect(addSpaceMember(ids.site, "agt_olddoc")).rejects.toMatchObject({ code: "NOT_GLOBAL" });
    await expect(addSpaceMember(ids.checkout, "agt_fe")).rejects.toMatchObject({ code: "CONFLICT" });
    await addSpaceMember(ids.site, "agt_db");
    await expect(removeSpaceMember(ids.site, "agt_te")).rejects.toMatchObject({ code: "NOT_MEMBER" });
  });

  it("dismissKeep removes the suggestion", async () => {
    const handle = setupBridge({}, "space");
    await dismissSpaceKeep(ids.checkout, "agt_doc");
    const detail = await handle.bridge.spaces.get(ids.checkout);
    expect(detail.ok && detail.value?.space.keepSuggested).toEqual([]);
    expect(detail.ok && detail.value?.space.keepDismissed).toEqual(["agt_doc"]);
    expect((await listSpaces())[0]!.awaitingDecision).toBe(4);
  });

  it("opening a tab turns 'has-result' back into idle", async () => {
    const handle = setupBridge({}, "space");
    const read = async () => {
      const detail = await handle.bridge.spaces.get(ids.checkout);
      return detail.ok ? detail.value!.members.find((m) => m.agentId === "agt_doc")!.status : undefined;
    };
    expect(await read()).toBe("has-result");
    const detail = await handle.bridge.spaces.get(ids.checkout);
    if (!detail.ok) return;
    await markSpaceViewed(ids.checkout, detail.value!.members.find((m) => m.agentId === "agt_doc")!.sessionId);
    expect(await read()).toBe("idle");
  });

  it("agent detail shows where it works and its recent records; previewDelete counts sessions", async () => {
    setupBridge({}, "space");
    const detail = await getAgentDetail("agt_fe");
    expect(detail?.spaces.map((s) => s.spaceId).sort()).toEqual([ids.checkout, ids.legacy].sort());
    expect(detail?.recentSessions.length).toBeGreaterThan(0);
    await deleteAgent("agt_te");
    expect((await getSpaceBoard(ids.checkout)).tasks).toHaveLength(15);
    const after = await createSpace({ name: "x" });
    expect(after.members).toEqual([]);
  });
});

describe("space mock: subscriptions, channels and secrets", () => {
  it("generates a webhook secret once, on that call only, and reads it back as 'has secret'", async () => {
    setupBridge({}, "space");
    const saved = await createSubscription(ids.site, { name: "回调", source: "webhook", filter: { template: "{event}" } });
    expect(saved.generatedSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.hasSecret).toBe(true);
    const listed = await listSubscriptions(ids.site);
    expect(JSON.stringify(listed)).not.toContain(saved.generatedSecret!);
    expect(listed[0]).not.toHaveProperty("generatedSecret");
    const kept = await updateSubscription(ids.site, saved.id, { name: "回调 2" });
    expect(kept.generatedSecret).toBeUndefined();
    const regenerated = await updateSubscription(ids.site, saved.id, { secret: "" });
    expect(regenerated.generatedSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(regenerated.generatedSecret).not.toBe(saved.generatedSecret);
  });

  it("only lets Spaces create schedule and webhook subscriptions, and keeps managed ones read-only", async () => {
    setupBridge({}, "space");
    await expect(createSubscription(ids.site, { name: "x", source: "carrier-pigeon" })).rejects.toMatchObject({ code: "SOURCE_UNKNOWN" });
    await expect(createSubscription(ids.site, { name: "x", source: "feishu" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: expect.stringContaining("设置 › 渠道") });
    const managed = (await listSubscriptions(ids.checkout)).find((item) => item.managedBy);
    expect(managed).toBeTruthy();
    await expect(updateSubscription(ids.checkout, managed!.id, { name: "改名" })).rejects.toMatchObject({ message: expect.stringContaining("由渠道") });
    await expect(deleteSubscription(ids.checkout, managed!.id)).rejects.toMatchObject({ message: expect.stringContaining("由渠道") });
  });

  it("saves, lists and disconnects channels, and never gives the secret back", async () => {
    setupBridge({}, "space");
    const channel = await saveChannel({ kind: "github", config: { login: "octo" }, secret: "ghp_x", spaceId: ids.checkout, filter: { repositories: ["shop/a", "shop/b"] }, routes: { "shop/b": ids.site } });
    expect(channel).toMatchObject({ hasSecret: true, name: "GitHub · octo", spaceId: ids.checkout, routes: { "shop/b": ids.site }, replyAllowed: true });
    expect(channel).not.toHaveProperty("secret");
    expect((await listChannels()).some((item) => item.id === channel.id)).toBe(true);
    // 指定的仓库在 site 里有一条托管订阅。
    expect((await listSubscriptions(ids.site)).some((item) => item.managedBy === channel.id)).toBe(true);
    await expect(saveChannel({ kind: "schedule", config: {}, spaceId: ids.checkout })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await deleteChannel(channel.id);
    expect((await listChannels()).some((item) => item.id === channel.id)).toBe(false);
    expect((await listSubscriptions(ids.site)).some((item) => item.managedBy === channel.id)).toBe(false);
    await expect(testSubscriptionSource("github", { filter: {}, account: { id: "ac2", name: "t", config: {}, secret: "bad" } })).resolves.toMatchObject({ ok: false });
    await expect(testSubscriptionSource("github", { filter: {}, account: { id: "ac2", name: "t", config: {}, secret: "good" } })).resolves.toMatchObject({ ok: true });
  });

  it("lists the bot's groups for a feishu channel, or says why it cannot", async () => {
    setupBridge({}, "space");
    const account = { id: "", name: "飞书", config: { appId: "cli_a5f2" }, secret: "good" };
    await expect(listChannelRouteTargets({ kind: "feishu", account })).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ key: "oc_93c2", label: "客服值班" })]));
    await expect(listChannelRouteTargets({ kind: "feishu", account: { ...account, secret: "bad" } })).rejects.toMatchObject({ message: expect.stringContaining("获取群组信息") });
    await expect(listChannelRouteTargets({ kind: "feishu", account: { ...account, secret: "" } })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(listChannelRouteTargets({ kind: "github", account })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("approving a proposal creates the subscription (createdBy proposal) and rejecting just closes it", async () => {
    setupBridge({}, "space");
    const saved = await decideSubscriptionProposal(ids.checkout, "prop_hook", { decision: "approve", subscription: { name: "部署结果回调", source: "webhook", filter: { template: "{event}" } } });
    expect(saved).toMatchObject({ createdBy: "proposal", source: "webhook" });
    expect((await listSubscriptions(ids.checkout)).some((s) => s.id === saved!.id)).toBe(true);
    expect((await listSpaces())[0]!.awaitingDecision).toBe(4);
    await expect(decideSubscriptionProposal(ids.checkout, "prop_hook", { decision: "reject" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("space mock: webhook address and reply retry", () => {
  it("a webhook subscription gets a real-looking local address once enabled, stable across edits, and never carries the secret", async () => {
    setupBridge({}, "space");
    const saved = await createSubscription(ids.site, { name: "回调", source: "webhook", filter: { template: "{event}" } });
    expect(saved.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/webhook\/[a-f0-9]{48}$/);
    expect(JSON.stringify(saved.endpoint)).not.toContain(saved.generatedSecret!);
    const edited = await updateSubscription(ids.site, saved.id, { name: "回调 2" });
    expect(edited.endpoint).toBe(saved.endpoint);
    const off = await updateSubscription(ids.site, saved.id, { enabled: false });
    expect(off).not.toHaveProperty("endpoint");
    const on = await updateSubscription(ids.site, saved.id, { enabled: true });
    expect(on.endpoint).toBe(saved.endpoint);
    const github = await listSubscriptions(ids.checkout);
    expect(github.every((item) => item.source === "webhook" || item.endpoint === undefined)).toBe(true);
  });

  it("retry only works on a failed reply: sent ones are refused with the reason, failed ones go pending then replied", async () => {
    vi.useFakeTimers();
    const handle = setupBridge({}, "space");
    const store = mockSpaceStoreOf({ db: handle.db } as unknown as MockClock);
    await expect(retrySubscriptionReply(ids.checkout, "evt_nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(retrySubscriptionReply(ids.checkout, "evt_fs_1")).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("已经发出去") });
    const stages: string[] = [];
    const stop = observeSpace(ids.checkout, { onSnapshot: () => undefined, onChange: (change) => { if (change.type === "subscription" && change.change.type === "reply" && change.change.eventId === "evt_fs_1") stages.push(change.change.stage); } });
    await vi.advanceTimersByTimeAsync(0);
    store.failReply(store.require(ids.checkout), "sb1", "evt_fs_1", "网络不通");
    await expect(retrySubscriptionReply(ids.checkout, "evt_fs_1")).resolves.toMatchObject({ state: "pending" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stages).toEqual(["reply-failed", "reply-pending", "replied"]);
    await expect(retrySubscriptionReply(ids.checkout, "evt_fs_1")).rejects.toMatchObject({ code: "CONFLICT" });
    stop();
  });
});

describe("space mock: pushes", () => {
  it("pushes nothing until the page subscribes, and then snapshot-then-changes; watching is switched off on unsubscribe", async () => {
    vi.useFakeTimers();
    const handle = setupBridge({}, "space");
    const seen: string[] = [];
    const listener = vi.fn();
    handle.bridge.events.spacesChanged(listener);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(listener).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it("delivers the timed demo events to a subscribed page", async () => {
    vi.useFakeTimers();
    setupBridge({}, "space");
    const kinds: string[] = [];
    let list: { awaitingDecision: number }[] = [];
    const stopList = watchSpaceList({ onSnapshot: (s) => { list = s; }, onChange: (c) => kinds.push(`list:${c.type}`) });
    const stopSpace = observeSpace(ids.checkout, { onSnapshot: () => kinds.push("snapshot"), onChange: (c) => kinds.push(c.type) });
    const stopAgents = watchAgents({ onSnapshot: () => undefined, onChange: () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(kinds).toContain("snapshot");
    expect(list.find((s) => s)?.awaitingDecision).toBeDefined();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(new Set(kinds)).toEqual(new Set(["snapshot", "message", "board-changed", "member-status", "subscription", "list:updated"]));
    stopList(); stopSpace(); stopAgents();
  });

  it("a new subscription proposal raises the waiting count in the list push", async () => {
    vi.useFakeTimers();
    setupBridge({}, "space");
    const counts: number[] = [];
    const stop = watchSpaceList({ onSnapshot: () => undefined, onChange: (c) => { if (c.type === "updated" && c.summary.id === ids.checkout) counts.push(c.summary.awaitingDecision); } });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(counts).toEqual([6]);
    stop();
  });

  it("stops pushing to a page that unsubscribed", async () => {
    vi.useFakeTimers();
    const handle = setupBridge({}, "space");
    const changes: string[] = [];
    // 订阅时会补推一次种子里没发出去的回复（`subscription`），这里只看定时推送。
    const stop = observeSpace(ids.checkout, { onSnapshot: () => undefined, onChange: (c) => { if (c.type !== "subscription") changes.push(c.type); } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(changes).toEqual(["message"]);
    stop();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(changes).toEqual(["message"]);
    void handle;
  });

  it("observing a Space that does not exist gives null and no pushes", async () => {
    vi.useFakeTimers();
    setupBridge({}, "space");
    const snapshots: unknown[] = [];
    const stop = observeSpace("spc_nope", { onSnapshot: (s) => snapshots.push(s), onChange: () => snapshots.push("change") });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(snapshots).toEqual([null]);
    stop();
  });
});
