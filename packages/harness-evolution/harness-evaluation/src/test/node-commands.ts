import { access } from "node:fs/promises";
import { basename, join, relative, isAbsolute } from "node:path";
import { vi } from "vitest";

// Windows cannot execute extensionless scripts via a shebang. Launch only the
// fixture scripts with Node, retaining the real process, output and cancellation
// code. Never fall back to Docker, Python or Harbor from the developer's PATH.
vi.mock("../process.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../process.js")>();
  const runCommand: typeof original.runCommand = async (command, args, options) => {
    const bin = options.env.FIXTURE_BIN;
    const root = options.env.HOME;
    if (!bin || !root) throw new Error("Missing fixture directory");
    const script = command === "docker" ? join(bin, "docker.cjs") : command;
    const local = relative(root, script);
    if (isAbsolute(local) || local.startsWith("..") || !["docker.cjs", "uv", "python", "python.exe", "harbor", "harbor.exe"].includes(basename(script))) {
      throw new Error("Unexpected fixture command: " + command);
    }
    await access(script);
    return original.runCommand(process.execPath, [script, ...args], options);
  };
  return { ...original, runCommand };
});
