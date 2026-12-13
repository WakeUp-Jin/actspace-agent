import { expect, it } from "vitest";
import { coreEvent, handCallTarget, handResultOrigin } from "../runtime-v2";

it("logs the requested service and tool once, without the remote arguments or mutating the dispatch", () => {
  const input = {
    agentRunId: "run", requestId: "req", turnId: "turn", stepId: "step", callId: "loan",
    pluginId: "actspace.tool-remote-hand", name: "remote_hand",
    args: { action: "call", server: "EV2", tool: "bash", args: { command: "pwd" } },
  };
  const call = coreEvent("tool/call", input);
  expect(call.data).toMatchObject({ name: "remote_hand", server: "EV2", tool: "bash", args: { args: "[REDACTED]" } });
  expect(JSON.stringify(call)).not.toContain("pwd");
  expect(input.args.args).toEqual({ command: "pwd" });
  expect(handCallTarget(input.name, { ...input.args, action: "list" })).toBeUndefined();
  expect(handCallTarget(input.name, { ...input.args, action: "read_output" })).toBeUndefined();
  expect(coreEvent("tool/call", { ...input, name: "local" }).data).toEqual({ ...input, name: "local" });
  const origin = { serverId: "host-2", serverName: "EV2", tool: "bash" };
  const detail = [{ label: "origin", value: origin }];
  expect(handResultOrigin(input.name, detail)).toEqual(origin);
  expect(handResultOrigin("local", detail)).toBeUndefined();
});
