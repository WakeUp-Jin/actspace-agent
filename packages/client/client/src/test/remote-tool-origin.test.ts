import { describe, expect, it } from "vitest";
import type { RuntimeToolView } from "@actspace/shared/runtime-v2/projection";
import type { RuntimeStreamEvent } from "@actspace/shared";
import type { AgentLiveEvent } from "@actspace/shared/runtime-v2";
import { FixedRendererStreamAdapter } from "../live/stream-adapter.js";
import { toolEntryToBlock } from "../live/stream-blocks.js";
import { toolPreview } from "../sessions/tool-card.js";

const origin = { serverId: "host-1", serverName: "Ubuntu Dev", tool: "bash" };
const view = (extra: Partial<RuntimeToolView> = {}) => ({ kind: "tool", schemaVersion: 1, name: "ubuntu-dev__bash", state: "running", summary: "run", detail: [], artifacts: [], modelOutput: null, failure: null, renderer: null, ...extra }) as unknown as RuntimeToolView;
const call = { args: { command: "ls" } };

describe("remote tool card", () => {
  it("labels a finished borrowed Bash preview from the resolved origin even without journal arguments", () => {
    const remote = view({ name: "bash", origin, state: "completed" });
    expect(toolPreview("bash", remote, {}, { args: {} }, undefined, "s", "r")).toMatchObject({
      kind: "bash", title: "Ubuntu Dev · bash", commandPreview: "Ubuntu Dev · bash", command: "",
    });
    expect(toolPreview("bash", undefined, {}, call, undefined, "s", "r")).toMatchObject({
      kind: "bash", title: "Bash command", commandPreview: "ls", command: "ls",
    });
  });

  it("renders a call that ran on a server as the original tool", () => {
    const remote = toolPreview("ubuntu-dev__bash", view({ origin }), {}, call, undefined, "s", "r", "running", undefined);
    const local = toolPreview("bash", undefined, {}, call, undefined, "s", "r", "running", undefined);
    expect(remote.kind).toBe("bash");
    expect(remote.kind).toBe(local.kind);
  });

  it("falls back to the proxy name when no origin is known", () => {
    expect(toolPreview("ubuntu-dev__bash", view(), {}, call, undefined, "s", "r", "running", undefined).kind).not.toBe("bash");
  });
});

describe("remote tool rows in a live run", () => {
  const ids = { sessionId: "s", agentRunId: "run", turnId: "turn", stepId: "step", requestId: "req" };
  const resolve = (name: string) => name === "e17fb613aa5e__bash" ? { serverId: "host-1", serverName: "Ubuntu Dev", tool: "bash" } : undefined;
  const run = (result?: Record<string, unknown>, resolver: ConstructorParameters<typeof FixedRendererStreamAdapter>[2] = resolve) => {
    const adapter = new FixedRendererStreamAdapter(() => undefined, 0, resolver);
    const events: RuntimeStreamEvent[] = [];
    adapter.subscribe(event => events.push(event));
    const name = "e17fb613aa5e__bash";
    adapter.accept({ ...ids, kind: "tool-prepared", callId: "c1", name, arguments: { command: "uname -a" } } as unknown as AgentLiveEvent);
    adapter.accept({ ...ids, kind: "tool-started", callId: "c1", name } as unknown as AgentLiveEvent);
    if (result) adapter.accept({ ...ids, kind: "tool-finished", callId: "c1", name, resultEventId: "e1", result } as unknown as AgentLiveEvent);
    return events;
  };
  const previewOf = (events: RuntimeStreamEvent[], type: string) => (events.find(event => event.type === type) as { preview: { kind: string; status?: string; command?: string } }).preview;

  it("draws the running and prepared rows as the original tool, with the command", () => {
    const events = run();
    expect(previewOf(events, "tool_call_streaming")).toMatchObject({ kind: "bash", command: "uname -a" });
    expect(previewOf(events, "tool_started")).toMatchObject({ kind: "bash", command: "uname -a" });
  });

  it("shows a refused call as 已拒绝 (denied) and keeps a failed one failed", () => {
    const denied = run({ status: "failed", summary: "user-denied", failure: { code: "APPROVAL_DENIED", message: "user-denied", retryable: false } });
    expect(denied.find(event => event.type === "tool_finished")).toMatchObject({ status: "denied", isError: true, preview: { kind: "bash", status: "denied" } });
    const failed = run({ status: "failed", summary: "offline", failure: { code: "SERVER_OFFLINE", message: "offline", retryable: true } });
    expect(failed.find(event => event.type === "tool_finished")).toMatchObject({ status: "failed", preview: { kind: "bash", status: "failed" } });
  });

  it("recognises a remote call from its result when the server is no longer in the list", () => {
    const origin = { serverId: "host-1", serverName: "Ubuntu Dev", tool: "bash" };
    const events = run({ status: "failed", summary: "no", failure: { code: "APPROVAL_DENIED", message: "no", retryable: false }, detail: [{ label: "origin", value: origin }] }, () => undefined);
    expect(events.find(event => event.type === "tool_finished")).toMatchObject({ status: "denied", preview: { kind: "bash" } });
  });

  it("never treats a local tool's failure code as a refusal", () => {
    const events = run({ status: "failed", summary: "x", failure: { code: "APPROVAL_DENIED", message: "x", retryable: false } }, () => undefined);
    expect(events.find(event => event.type === "tool_finished")).toMatchObject({ status: "failed" });
  });

  it("gives the block the proxy origin for the server label, and none to generic rows", () => {
    const bash = toolEntryToBlock("c1", { toolName: "e17fb613aa5e__bash", preview: { kind: "bash", status: "running", title: "Bash command", command: "ls", commandPreview: "ls" } as never }, "t");
    expect(bash).toMatchObject({ kind: "bash", origin: { serverId: "", serverName: "e17fb613aa5e", tool: "bash" } });
    const generic = toolEntryToBlock("c2", { toolName: "e17fb613aa5e__task_list", preview: { kind: "generic", title: "task_list", content: "" } }, "t");
    expect(generic).not.toHaveProperty("origin");
    expect(toolEntryToBlock("c3", { toolName: "bash", preview: { kind: "bash", status: "running", title: "Bash command", command: "ls", commandPreview: "ls" } as never }, "t")).not.toHaveProperty("origin");
  });

  it("keeps a recovered read's server on the running row without altering the path or duplicating a generic label", () => {
    const origin = { serverId: "host", serverName: "RiverLab", tool: "read_file" };
    const preview = { kind: "read" as const, filePath: "/peer/[REDACTED].txt", displayText: "Read" };
    const entry = { toolName: "remote_hand", preview, origin, approvalRequestId: "q" };
    expect(toolEntryToBlock("loan", entry, "t")).toMatchObject({ kind: "read", status: "running", origin, filePath: preview.filePath });
    expect(toolEntryToBlock("local", { toolName: "read_file", preview }, "t")).not.toHaveProperty("origin");
    expect(toolEntryToBlock("loan", { ...entry, preview: { kind: "generic", title: "RiverLab · read_file", content: "" } }, "t")).not.toHaveProperty("origin");
  });

  it("settles a persisted refusal as denied and renders the original tool name in generic rows", () => {
    const denied = view({ state: "denied", origin });
    expect(toolPreview("ubuntu-dev__bash", denied, { status: "failed" }, call, undefined, "s", "r", "finished", undefined)).toMatchObject({ kind: "bash", status: "denied" });
    const generic = toolPreview("ubuntu-dev__task_list", view({ origin: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "task_list" }, state: "completed" }), {}, {}, undefined, "s", "r", "finished", undefined);
    expect(generic).toMatchObject({ kind: "generic", title: "查看后台任务", content: "" });
  });
});

describe("approval presentation lifecycle", () => {
  it("keeps a missing borrowed directory distinct from an explicit dot or local default", () => {
    const directory = view({ name: "list_directory", origin: { ...origin, tool: "list_directory" }, state: "completed" });
    const preview = (tool?: RuntimeToolView, path?: string) => toolPreview("list_directory", tool,
      { detail: [{ label: "result", value: { entryCount: 19 } }] }, { args: path ? { path } : {} },
      undefined, "s", "run", "finished", "/local");
    expect(preview(directory)).toMatchObject({ kind: "directory_list", path: "[REDACTED]", entryCount: 19 });
    expect(preview(directory, ".")).toMatchObject({ path: "." });
    expect(preview(directory, "/local/peer")).toMatchObject({ path: "/local/peer" });
    expect(preview()).toMatchObject({ path: "." });
  });

  it.each(["completed", "failed"])("never describes a %s command as still waiting", status => {
    const preview = toolPreview("bash", undefined, { status, modelOutput: [{ type: "text", text: "result" }] }, {}, undefined, "s", "run");
    const failed = status === "failed";
    expect(toolEntryToBlock("c", { toolName: "bash", preview, finished: true, isError: failed }, "t"))
      .toMatchObject({ kind: "bash", command: "", status: failed ? "failed" : "success", [failed ? "stderr" : "stdout"]: "result" });
  });

  it("scopes approval inputs by session, run and call, then releases them on every terminal path", () => {
    const adapter = new FixedRendererStreamAdapter();
    const input = { command: "safe" };
    const ids = { sessionId: "s", agentRunId: "r", turnId: "t", requestId: "q", name: "bash", callId: "c" };
    adapter.rememberApproval("s", "r", "c", input, true);
    expect(adapter.preparedArgs("other", "r", "c")).toBeUndefined();
    expect(adapter.preparedArgs("s", "other", "c")).toBeUndefined();
    expect(adapter.preparedArgs("s", "r", "other")).toBeUndefined();
    expect(adapter.preparedArgs("s", "r", "c")).toEqual(input);
    adapter.accept({ ...ids, kind: "tool-finished", resultEventId: "e", result: { status: "completed" } });
    adapter.rememberApproval("s", "r", "c", input, true);
    expect(adapter.preparedArgs("s", "r", "c")).toBeUndefined();
    adapter.rememberApproval("s", "r", "late", input, true);
    adapter.accept({ ...ids, kind: "run-state", message: "aborted" });
    expect(adapter.preparedArgs("s", "r", "late")).toBeUndefined();
    adapter.rememberApproval("s", "r2", "c", input, false);
    adapter.dispose();
    expect(adapter.preparedArgs("s", "r2", "c")).toBeUndefined();
  });
});
