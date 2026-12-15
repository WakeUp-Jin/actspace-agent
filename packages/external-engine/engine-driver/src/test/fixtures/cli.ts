import type { ExecFileException, ExecFileOptionsWithStringEncoding, SpawnOptions } from "node:child_process";
import { realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, vi } from "vitest";

export function fixtureCommand(name: "claude" | "codex") {
  return fileURLToPath(new URL(`./fake-${name}.mjs`, import.meta.url));
}

// Windows does not interpret executable shebangs. Only adapt this suite's registered
// scripts to "node <script> <args>". Process creation, stdio and termination stay real.
const scripts = new Set([fixtureCommand("claude"), fixtureCommand("codex")]);
const installed = new Set<string>();
afterEach(() => installed.clear());

vi.mock("node:child_process", async (load) => {
  const child = await load<typeof import("node:child_process")>();
  if (process.platform !== "win32") return child;
  return {
    ...child,
    spawn(file: string, args: string[], options: SpawnOptions) {
      return scripts.has(file) || installed.has(file)
        ? child.spawn(process.execPath, [file, ...args], { ...options, windowsHide: true })
        : child.spawn(file, args, options);
    },
    execFile(file: string, args: string[], options: ExecFileOptionsWithStringEncoding,
      done: (error: ExecFileException | null, stdout: string, stderr: string) => void) {
      return installed.has(file)
        ? child.execFile(process.execPath, [file, ...args], options, done)
        : child.execFile(file, args, options, done);
    },
  };
});

export async function installFixture(dir: string, name: "claude" | "codex", failure?: string) {
  const command = join(dir, name + (process.platform === "win32" ? ".exe" : ""));
  const fail = `console.error(${JSON.stringify(failure)}); process.exit(1);`;
  if (process.platform === "win32") {
    const fixture = new URL(`./fake-${name}.mjs`, import.meta.url);
    await writeFile(command, failure ? fail : `import(${JSON.stringify(fixture.href)});`);
    installed.add(await realpath(command));
  } else {
    // Keep PATH isolated while satisfying the fixture's /usr/bin/env node shebang.
    await symlink(process.execPath, join(dir, "node"));
    if (failure) await writeFile(command, `#!/usr/bin/env node\n${fail}\n`, { mode: 0o755 });
    else await symlink(fixtureCommand(name), command);
  }
  return command;
}
