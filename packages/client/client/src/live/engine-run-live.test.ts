import { describe, expect, it } from "vitest";
import type { RuntimeStreamEvent } from "@actspace/shared";
import type { AgentLiveEvent } from "@actspace/shared/runtime-v2";
import { createEmptyStreamingState, createLiveRunStore } from "./index.js";
import { FixedRendererStreamAdapter } from "./stream-adapter.js";

// 外部引擎运行器（engine-runner）发的 live 事件形状：和 AgentLoop 一样，工具写完结果后发 tool-finished，
// 一轮写完 turn/end 后发 run-state completed/aborted/failed。界面的工具行和运行状态靠它们收尾（验收 BUG-2）。

const ids = { sessionId: "s", agentRunId: "run", turnId: "turn", stepId: "step", requestId: "req" };
const live = (event: Record<string, unknown>) => ({ ...ids, ...event }) as unknown as AgentLiveEvent;
const noSteer = () => undefined;
const toolResult = (status: string) => ({ callId: "call-1", pluginId: "external-engine", name: "Bash", status, summary: "sleep 5; ls", modelOutput: [], detail: [], artifacts: [], failure: null, renderer: null });

function run(events: AgentLiveEvent[]) {
  const store = createLiveRunStore();
  store.start({ sessionId: "s", agentRunId: "run", state: createEmptyStreamingState(), userBlock: null, aborting: false });
  const adapter = new FixedRendererStreamAdapter(() => undefined, 0);
  const emitted: RuntimeStreamEvent[] = [];
  adapter.subscribe(event => { emitted.push(event); store.applyStreamEvent(event, noSteer); });
  for (const event of events) adapter.accept(event);
  return { store, emitted };
}
const started = [live({ kind: "run-state", message: "started" }), live({ kind: "tool-prepared", callId: "call-1", name: "Bash", arguments: { command: "sleep 5; ls" } }), live({ kind: "tool-started", callId: "call-1", name: "Bash" })];
const runningTools = (store: ReturnType<typeof createLiveRunStore>) => [...store.get("s")!.state.activeTools.values()].filter(tool => !tool.terminalStatus);

describe("external engine live events", () => {
  it("a tool-finished ends the tool row and run-state completed emits agent_run_finished", () => {
    const { store, emitted } = run([...started, live({ kind: "tool-finished", callId: "call-1", name: "Bash", result: toolResult("completed"), resultEventId: "v2-70" }), live({ kind: "run-state", message: "completed" })]);
    expect(emitted.map(event => event.type)).toContain("tool_finished");
    expect(emitted.at(-1)?.type).toBe("agent_run_finished");
    expect(runningTools(store)).toEqual([]);
  });

  it("a stop ends the running tool as aborted and emits agent_run_aborted", () => {
    const { store, emitted } = run([...started, live({ kind: "tool-finished", callId: "call-1", name: "Bash", result: toolResult("aborted"), resultEventId: "v2-70" }), live({ kind: "run-state", message: "aborted" })]);
    expect(emitted.find(event => event.type === "tool_finished")).toMatchObject({ status: "aborted", isError: true });
    expect(emitted.at(-1)?.type).toBe("agent_run_aborted");
    expect(runningTools(store)).toEqual([]);
  });

  it("without any run-state terminal the run never ends (the original defect)", () => {
    const { emitted } = run(started);
    expect(emitted.map(event => event.type)).not.toContain("agent_run_finished");
  });
});
