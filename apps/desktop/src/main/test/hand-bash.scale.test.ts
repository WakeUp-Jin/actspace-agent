import { createEmptyStreamingState, createLiveRunStore, FixedRendererStreamAdapter } from "@actspace/client/live";
import { syntheticJournal } from "@actspace/session-journal/testing";
import { coreEvent, detectScriptCommand } from "@actspace/shared/runtime-v2";
import { expect, it, vi } from "vitest";
import { HandPresentation } from "../remote-hosts/hand-presentation";

function preview(count: number) {
  const { journal, history } = syntheticJournal(count);
  const ids = { agentRunId: "run", turnId: "t", stepId: "s", requestId: "req", callId: "loan", name: "remote_hand" };
  const command = "echo\u00a0probe";
  const args = { action: "call", server: "server", tool: "bash", args: { command } };
  journal.append(coreEvent("turn/start", { ...ids, mode: "agent", modeRevision: 1 }));
  journal.append(coreEvent("step/start", { ...ids, stepIndex: 0 }));
  const call = journal.append(coreEvent("tool/call", { ...ids, pluginId: "actspace.tool-remote-hand", args }));
  const stream = new FixedRendererStreamAdapter();
  const hand = new HandPresentation();
  const store = createLiveRunStore();
  const live = { ...ids, sessionId: "coordinator" };
  store.start({ ...live, state: createEmptyStreamingState(), userBlock: null, aborting: false });
  stream.subscribe(event => store.applyStreamEvent(hand.output(event), () => undefined));
  const row = () => store.view(live.sessionId).blocks[0];
  try {
    stream.accept(hand.input({ ...live, kind: "tool-prepared", arguments: args }));
    const prepared = row();
    stream.accept(hand.input({ ...live, kind: "tool-finished", resultEventId: String(call.seq + 1),
      result: { status: "failed", summary: "Server offline", modelOutput: [], detail: [], artifacts: [],
        failure: { code: "SERVER_OFFLINE", message: "Server offline" } } }));
    const blocks = [prepared, row()];
    // BashRunBlock inspects both the prepared and the failed command. Stop a zero-progress loop before OOM.
    const charAt = String.prototype.charAt;
    let reads = 0;
    const spy = vi.spyOn(String.prototype, "charAt").mockImplementation(function (this: string, index) {
      if (this === command && ++reads > 8 * command.length) throw new Error("Bash preview scan stalled");
      return charAt.call(this, index);
    });
    try {
      for (const block of blocks) {
        if (block?.kind !== "bash" || block.command !== command) throw Error("missing borrowed command");
        expect(detectScriptCommand(block.command)).toBeUndefined();
      }
    } finally { spy.mockRestore(); }
    expect(blocks[1]).toMatchObject({ status: "failed", stderr: "Server offline" });
    return { reads, archived: history.eventsRead };
  } finally { stream.dispose(); }
}

it("bounds borrowed Bash preview work through an offline result on a long coordinator session", () => {
  const small = preview(1_000);
  expect(preview(10_000)).toEqual(small);
  expect(small.archived).toBe(0);
}, 60_000);
