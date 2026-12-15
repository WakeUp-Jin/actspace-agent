import { join } from "node:path";
import { vi } from "vitest";

// Windows cannot execute extensionless scripts via a shebang. Launch only the
// fixture scripts with Node, retaining the real process, output and cancellation
// code. Never fall back to Docker, Python or Harbor from the developer's PATH.
vi.mock("../process.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../process.js")>();
  const runCommand: typeof original.runCommand = (command, args, options) => {
    const bin = options.env.FIXTURE_BIN;
    if (!bin || !["docker", "python3", "harbor"].includes(command)) throw new Error("Unexpected fixture command: " + command);
    return original.runCommand(process.execPath, [join(bin, command + ".cjs"), ...args], options);
  };
  return { ...original, runCommand };
});
