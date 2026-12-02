import { describe, expect, it } from "vitest";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { ToolExecutionResult } from "@actspace/tool-runtime";
import { completeToolView, createRunningToolView, type ToolProjectionIdentity } from "../projection/tool-dto";
const labels = (view: { detail: readonly unknown[] }) => view.detail.flatMap(block => (block as { items: { label: string }[] }).items.map(item => item.label));

const identity = (over: Partial<ToolProjectionIdentity> = {}): ToolProjectionIdentity => ({ sessionId: "s", agentRunId: "r", turnId: "t", stepId: "p", pluginId: "actspace.tool-remote-hand", name: "ubuntu-dev__bash", callId: "c", ...over });
const event = { time: "2026-12-02T00:00:00.000Z" } as SessionEventEnvelopeV1;
const result = (over: Record<string, unknown> = {}) => ({ status: "completed", summary: "done", modelOutput: [], detail: [], artifacts: [], ...over }) as unknown as ToolExecutionResult;

describe("remote tool origin in the projection", () => {
  it("derives the server from the proxy name while the call runs", () => {
    expect(createRunningToolView(identity(), event, {}).origin).toEqual({ serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" });
  });

  it("leaves local tools and malformed proxy names without an origin", () => {
    expect(createRunningToolView(identity({ pluginId: "actspace.shell-tools", name: "bash" }), event, {})).not.toHaveProperty("origin");
    expect(createRunningToolView(identity({ pluginId: "actspace.shell-tools", name: "a__b" }), event, {})).not.toHaveProperty("origin");
    expect(createRunningToolView(identity({ name: "__bash" }), event, {})).not.toHaveProperty("origin");
    expect(createRunningToolView(identity({ name: "ubuntu-dev__" }), event, {})).not.toHaveProperty("origin");
  });

  it("takes the exact origin from the result and hides that detail block", () => {
    const running = createRunningToolView(identity(), event, {});
    const origin = { serverId: "host-1", serverName: "Ubuntu Dev", tool: "bash" };
    const done = completeToolView(running, result({ detail: [{ label: "output", value: "ok" }, { label: "origin", value: origin }] }), "2026-12-02T00:00:01.000Z");
    expect(done.origin).toEqual(origin);
    expect(labels(done)).toEqual(["output"]);
  });

  it("keeps the running origin when the result has none, and keeps an unparsable origin block visible", () => {
    const running = createRunningToolView(identity(), event, {});
    const none = completeToolView(running, result(), "2026-12-02T00:00:01.000Z");
    expect(none.origin).toEqual(running.origin);
    const bad = completeToolView(running, result({ detail: [{ label: "origin", value: "nope" }] }), "2026-12-02T00:00:01.000Z");
    expect(bad.origin).toEqual(running.origin);
    expect(labels(bad)).toEqual(["origin"]);
  });

  it("carries the origin on a failed remote call", () => {
    const running = createRunningToolView(identity(), event, {});
    const origin = { serverId: "host-1", serverName: "Ubuntu Dev", tool: "bash" };
    const failed = completeToolView(running, result({ status: "failed", failure: { code: "SERVER_OFFLINE", message: "offline" }, detail: [{ label: "origin", value: origin }] }), "2026-12-02T00:00:01.000Z");
    expect(failed).toMatchObject({ state: "failed", origin });
  });

  it("projects a refusal on a server as denied, a failure of it as failed", () => {
    const running = createRunningToolView(identity(), event, {});
    const refuse = (code: string) => completeToolView(running, result({ status: "failed", failure: { code, message: "no" } }), "2026-12-02T00:00:01.000Z");
    expect(refuse("APPROVAL_DENIED").state).toBe("denied");
    expect(refuse("POLICY_DENIED").state).toBe("denied");
    expect(refuse("APPROVAL_TIMEOUT").state).toBe("failed");
    expect(refuse("REMOTE_ERROR").state).toBe("failed");
  });

  it("does not turn a local tool's failure code into a denial", () => {
    const local = createRunningToolView(identity({ pluginId: "actspace.shell-tools", name: "bash" }), event, {});
    expect(completeToolView(local, result({ status: "failed", failure: { code: "APPROVAL_DENIED", message: "no" } }), "2026-12-02T00:00:01.000Z").state).toBe("failed");
  });
});
