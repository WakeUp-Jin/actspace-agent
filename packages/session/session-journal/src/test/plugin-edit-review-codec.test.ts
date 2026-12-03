import { describe, expect, it } from "vitest";
import { createCoreCodecRegistry } from "../index.js";

const asked = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, requestId: "r1", callId: "c1", sessionId: "s1", agentRunId: "run1", agentId: "main", pluginId: "actspace.plugin-manager",
  toolName: "plugin_edit_submit", definitionDigest: "d", normalizedArgsDigest: "n",
  reasons: [{ code: "plugin-edit", message: "提交插件修改" }], resources: [], grantSuggestions: [], supportedLifetimes: ["once"],
  requestedAt: "2026-11-29T00:00:00.000Z", expiresAt: "2026-11-29T01:00:00.000Z", ...extra,
});
const review = { kind: "plugin-edit", edit: "weather", purpose: "查天气", summary: ["新增插件包"], effective: "next-step", hostCapabilities: [], kernelPlugins: [], hostPlugins: [], files: [{ path: "bundles/weather/patch.yml", status: "added", baseline: "approved", diff: "+x", truncated: false }] };

describe("permission/asked review", () => {
  const codec = createCoreCodecRegistry().get("permission/asked")!;

  it("accepts a request without review and with a valid review", () => {
    expect(() => codec.validate(asked() as never)).not.toThrow();
    expect(() => codec.validate(asked({ review }) as never)).not.toThrow();
  });

  it("rejects an invalid review", () => {
    expect(() => codec.validate(asked({ review: { ...review, effective: "soon" } }) as never)).toThrow(/effective/);
  });

  it("decodes context and replay fields through shared validation", () => {
    const changes = { tools: { added: [], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] }, context: [{ entryId: "system/test", mode: "append", defaultText: "old", finalText: "old\nnew", diff: "+new", residentDelta: 4 }] };
    const replay = { status: "ran", sessions: [{ sessionId: "s1", status: "ran", verdict: "same", reason: "No change", tracePaths: { current: "/current.json", candidate: "/candidate.json" } }] };
    expect(() => codec.validate(asked({ review: { ...review, changes, kinds: ["context"], replay } }) as never)).not.toThrow();
    expect(() => codec.validate(asked({ review: { ...review, changes: { ...changes, context: [{ ...changes.context[0], residentDelta: "4" }] } } }) as never)).toThrow(/residentDelta/);
    expect(() => codec.validate(asked({ review: { ...review, evaluation: { status: "unsupported", message: "Host", replay: { ...replay, sessions: [{ ...replay.sessions[0], tracePaths: null }] } } } }) as never)).toThrow(/tracePaths/);
  });
});

describe("permission/decided reason", () => {
  const codec = createCoreCodecRegistry().get("permission/decided")!;
  const denied = (extra: Record<string, unknown> = {}) => ({ requestId: "r1", kind: "deny", code: "user-denied", decidedAt: "2026-11-29T00:00:00.000Z", ...extra });

  it("accepts a deny with or without a reason", () => {
    expect(() => codec.validate(denied() as never)).not.toThrow();
    expect(() => codec.validate(denied({ reason: "工具名太长" }) as never)).not.toThrow();
  });

  it("rejects a reason on an approval or a reason that is not a string", () => {
    expect(() => codec.validate({ requestId: "r1", kind: "once", decidedAt: "2026-11-29T00:00:00.000Z", reason: "x" } as never)).toThrow(/reason/);
    expect(() => codec.validate(denied({ reason: 3 }) as never)).toThrow(/reason/);
  });
});

it("reads a legacy next-message review as idle without mutating the stored event", () => {
  const registry = createCoreCodecRegistry();
  const data = asked({ review: { ...review, effective: "next-message" } });
  const resolved = registry.resolve({ type: "permission/asked", eventVersion: 1, criticality: "required", source: { ownerPluginId: "@actspace/core" }, data } as never);
  expect(resolved).toMatchObject({ kind: "known", data: { review: { effective: "idle" } } });
  expect(data.review).toMatchObject({ effective: "next-message" });
});
