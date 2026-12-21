import { expect, it } from "vitest";
import { desktopBridgeRoutes } from "../desktop-bridge";
import { HOST_METHOD_SPECS, isHostForwardMethod, parseHostRequest } from "../host-protocol";
import { isComputerUseSelectInput, isComputerUseSessionInput } from "../ipc/computer-use";
import { isComputerUsePauseReason, isComputerUseToolPreview } from "../computer-use";
import { coreEvent } from "../runtime-v2";

it("exposes only local, session-scoped user controls without any target or authorization parameters", () => {
  expect(isComputerUseSessionInput({ sessionId: "session" })).toBe(true);
  for (const input of [null, [], {}, { sessionId: " " }, { sessionId: "s\0" }, { sessionId: "x".repeat(129) },
    { sessionId: "s", windowId: "fake" }, { sessionId: "s", authorized: true }, { sessionId: "s", hostId: "other" }]) {
    expect(isComputerUseSessionInput(input)).toBe(false);
    expect(isComputerUseSelectInput(input)).toBe(false);
  }
  for (const method of ["computerUse.getState", "computerUse.select", "computerUse.pause", "computerUse.resume", "computerUse.stop"] as const) {
    expect(desktopBridgeRoutes[method]).toEqual({ kind: "host", method });
    expect(HOST_METHOD_SPECS[method]).toMatchObject({ scope: "session", access: method === "computerUse.getState" ? "read" : "write" });
    expect(isHostForwardMethod(method)).toBe(false);
    const request = { jsonrpc: "2.0", id: 1, method, params: { sessionId: "s" } };
    expect(() => parseHostRequest({ ...request, targetHostId: "remote" })).toThrow("Invalid forwarding target");
    expect(() => parseHostRequest({ ...request, forwarded: true })).toThrow("Invalid forwarding target");
  }
});

it("allows only the picker to specify an optional, exact control mode", () => {
  const session = { sessionId: "s" };
  expect(isComputerUseSelectInput(session)).toBe(true);
  for (const mode of ["background", "foreground"]) {
    expect(isComputerUseSelectInput({ ...session, mode })).toBe(true);
    expect(isComputerUseSessionInput({ ...session, mode })).toBe(false);
    expect(isComputerUseSelectInput({ ...session, mode, windowId: 1 })).toBe(false);
  }
  for (const mode of [undefined, null, false, {}, 123, "auto", "foreground "]) {
    expect(isComputerUseSelectInput({ ...session, mode })).toBe(false);
  }
  expect(isComputerUseSelectInput(Object.assign(Object.create({ mode: "foreground" }), session))).toBe(false);
});

it("distinguishes resumable pauses from errors that end control or only fail the action", () => {
  for (const code of ["paused", "focus_lost", "geometry_changed", "occluded", "invalid_geometry", "target_in_use", "background_unavailable"]) {
    expect(isComputerUsePauseReason(code)).toBe(true);
  }
  for (const code of ["stale_frame", "disconnected", "emergency_stop", "target_lost", "input_denied", "not_selected", null]) {
    expect(isComputerUsePauseReason(code)).toBe(false);
  }
});

it("checks the small public preview schema and rejects overly broad renderer payloads", () => {
  const frame = { frameId: "F1", artifactId: "mock-computer-image", capturedAt: "2026-10-06T08:58:00Z", width: 600, height: 320, historical: false };
  const preview = { action: "screenshot", delivery: "not_sent", frame };
  expect(isComputerUseToolPreview(preview)).toBe(true);
  expect(isComputerUseToolPreview({ action: "key", code: "input_failed", delivery: "unknown" })).toBe(true);
  for (const code of ["background_unavailable", "target_in_use"]) {
    expect(isComputerUseToolPreview({ action: "click", code, delivery: "not_sent" })).toBe(true);
  }
  for (const value of [null, {}, { ...preview, text: "secret" }, { ...preview, action: "run" }, { ...preview, code: "/path" },
    { ...preview, frame: { ...frame, bytes: [] } }, { ...preview, frame: { ...frame, width: 0 } }, { ...preview, frame: { ...frame, artifactId: "../file" } }]) {
    expect(isComputerUseToolPreview(value)).toBe(false);
  }
});

it("scrubs assistant and tool/call arguments without mutating the execution input", () => {
  const ids = { requestId: "r", stepId: "step", turnId: "t" };
  const args = { action: "type", text: "private", frameId: "f" };
  const call = { type: "tool-call", name: "computer_use", callId: "c", arguments: JSON.stringify(args) };
  const assistant = coreEvent("assistant/message", { ...ids, messageId: "m", content: [call, { ...call, arguments: "private{" }], finishReason: "tool", usage: {} });
  const event = coreEvent("tool/call", { ...ids, agentRunId: "a", callId: "c", pluginId: "unknown", name: call.name, args });
  for (const record of [assistant, event]) {
    expect(JSON.stringify(record)).not.toContain("private");
    expect(JSON.stringify(record)).toContain("[REDACTED]");
  }
  expect(JSON.parse(call.arguments)).toEqual(args);
  expect(args.text).toBe("private");
});
