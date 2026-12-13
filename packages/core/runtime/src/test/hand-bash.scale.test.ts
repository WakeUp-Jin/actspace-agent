import { tmpdir } from "node:os";
import { syntheticJournal } from "@actspace/session-journal/testing";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { ToolRuntime } from "@actspace/tool-runtime";
import { registerTools } from "@actspace/tool-shell";
import { expect, it, vi } from "vitest";

async function evaluate(count: number) {
  const { journal, history } = syntheticJournal(count);
  const cursor = journal.lastSeq;
  const ids = { agentRunId: "r", turnId: "t", stepId: "s", requestId: "req", callId: "call" };
  const command = "echo\u00a0probe";
  journal.append(coreEvent("turn/start", { ...ids, mode: "agent", modeRevision: 1 }));
  journal.append(coreEvent("step/start", { ...ids, stepIndex: 0 }));
  journal.append(coreEvent("tool/call", { ...ids, name: "bash", pluginId: "actspace.shell-tools", args: { command } }));
  const call = journal.eventsAfter(cursor).at(-1)!;
  const args = (call.data as { args: { command: string } }).args;
  const tools = new ToolRuntime();
  const registrations = registerTools(tools, {});
  const policy = tools.registry.capture("bash").permission;
  const context = { mode: "default" as const, workspaceRoot: tmpdir() };
  // Fail before a stalled scanner can fill the worker heap with empty tokens.
  const charAt = String.prototype.charAt;
  let reads = 0;
  const spy = vi.spyOn(String.prototype, "charAt").mockImplementation(function (this: string, index) {
    if (this === command && ++reads > 4 * command.length) throw new Error("Bash resource scan stalled");
    return charAt.call(this, index);
  });
  try {
    const resources = await policy.extractResources(args, { ...context, canonicalizeFile: async () => { throw Error("unused"); } });
    const decision = await policy.evaluate(args, resources, { ...context, hostCapabilities: ["process"] });
    expect(decision).toMatchObject({ kind: "deny", code: "BASH_COMMAND_DENIED" });
    return { reads, archived: history.eventsRead };
  } finally {
    spy.mockRestore();
    for (const item of registrations) await item.handle.dispose();
  }
}

it("bounds Bash admission work and reaches the Unicode whitespace rejection on a long hand session", async () => {
  const small = await evaluate(1_000);
  expect(await evaluate(10_000)).toEqual(small);
  expect(small.archived).toBe(0);
}, 60_000);
