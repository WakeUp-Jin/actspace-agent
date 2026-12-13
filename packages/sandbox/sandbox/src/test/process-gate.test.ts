import { expect, it, vi } from "vitest";
import { spawnHostProcess } from "../node-ports.js";

it.each([true, false])("requires a durable launch receipt before executing a process (accepted %s)", async accepted => {
  const clean = vi.fn(async () => {});
  let ready!: () => void;
  const gate = new Promise<void>(resolve => { ready = resolve; });
  const beforeStart = vi.fn(async () => {
    await gate;
    if (!accepted) throw new Error("could not persist receipt");
    return clean;
  });
  const child = spawnHostProcess({ command: process.execPath, args: ["-e", "process.stdout.write('ran')"],
    cwd: process.cwd(), env: {}, beforeStart });
  let output = "";
  child.onOutput(chunk => { output += chunk.text; });
  expect(beforeStart).toHaveBeenCalledWith(child.pid);
  expect(output).toBe("");
  ready();
  const exit = await child.exited;
  expect(output).toBe(accepted ? "ran" : "");
  expect(clean).toHaveBeenCalledTimes(accepted ? 1 : 0);
  if (accepted) expect(exit.exitCode).toBe(0);
  else expect(exit.startError).toContain("could not persist receipt");
});
