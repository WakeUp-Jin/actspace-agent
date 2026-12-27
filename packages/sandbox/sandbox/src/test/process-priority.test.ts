import { getPriority } from "node:os";
import { expect, it } from "vitest";
import { AGENT_COMMAND_NICE } from "@actspace/shared";
import { spawnHostProcess } from "../node-ports.js";

/** Prints the command's own priority, then the priority of a process it starts. */
const PRINT = `const os = require("node:os"); const { execFileSync } = require("node:child_process");
process.stdout.write(os.getPriority() + " " + execFileSync(process.execPath, ["-p", "require('node:os').getPriority()"]).toString().trim());`;

async function priorities(spec: { readonly nice?: number; readonly gated: boolean }): Promise<string> {
  const child = spawnHostProcess({ command: process.execPath, args: ["-e", PRINT], cwd: process.cwd(), env: process.env,
    ...(spec.nice === undefined ? {} : { nice: spec.nice }), ...(spec.gated ? { beforeStart: async () => async () => {} } : {}) });
  let output = "";
  child.onOutput(chunk => { if (chunk.stream === "stdout") output += chunk.text; });
  expect((await child.exited).exitCode).toBe(0);
  return output;
}

it.each([true, false])("starts a command, and what it starts, below the Host's priority (gated %s)", async gated => {
  // A Host that already runs lower than the requested value keeps its own.
  const expected = Math.max(getPriority(), AGENT_COMMAND_NICE);
  expect(await priorities({ nice: AGENT_COMMAND_NICE, gated })).toBe(`${expected} ${expected}`);
});

it("leaves a command without a priority at the Host's", async () => {
  expect(await priorities({ gated: false })).toBe(`${getPriority()} ${getPriority()}`);
});

it.runIf(process.platform === "darwin")("applies nice after the receipt without replacing the recorded PID", async () => {
  let receiptPriority: number | undefined;
  const child = spawnHostProcess({
    command: process.execPath, args: ["-p", "process.pid + ' ' + require('node:os').getPriority()"],
    cwd: process.cwd(), env: process.env, nice: AGENT_COMMAND_NICE,
    beforeStart: async pid => {
      receiptPriority = getPriority(pid);
      return async () => {};
    },
  });
  let output = "";
  child.onOutput(chunk => { output += chunk.text; });
  expect((await child.exited).exitCode).toBe(0);
  expect(receiptPriority).toBe(getPriority());
  expect(output.trim()).toBe(`${child.pid} ${Math.max(getPriority(), AGENT_COMMAND_NICE)}`);
});
