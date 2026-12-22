import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopPath, ACTSPACE_DESKTOP_DATA_ENV } from "@actspace/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import { checkEngineCommand, createEngineDetector, detectEngine } from "../index.js";

const test = it.skipIf(process.platform === "win32");

async function desktop() {
  const root = await mkdtemp(join(tmpdir(), "engine paths-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const bin = join(root, "bin");
  const dir = desktopPath(root, "enginePaths");
  await mkdir(bin);
  await mkdir(dir);
  const shell = join(root, "shell");
  await writeFile(shell, '#!/bin/sh\necho "$PATH"\n', { mode: 0o700 });
  vi.stubEnv("PATH", bin);
  vi.stubEnv("HOME", root);
  vi.stubEnv("SHELL", shell);
  vi.stubEnv("NVM_DIR", undefined);
  vi.stubEnv(ACTSPACE_DESKTOP_DATA_ENV, root);
  return { root, bin, dir };
}

for (const engine of ["claude-code", "codex"] as const) {
  test(`${engine} uses the chosen path immediately and never falls back from a broken override`, async () => {
    const { root, bin, dir } = await desktop();
    const name = engine === "codex" ? "codex" : "claude";
    const config = join(dir, engine + ".json");
    const detector = createEngineDetector();
    expect((await detector.detect(engine)).available).toBe(false);
    const script = engine === "codex" ? "codex-cli 1.0" : "1.0 (Claude Code)";
    const install = (path: string) => writeFile(path, `#!/bin/sh\necho "${script}"\n`, { mode: 0o700 });
    const selected = join(root, "my cli");
    await install(selected);
    await writeFile(config, JSON.stringify({ command: selected, revision: "1" }));
    expect(await detector.detect(engine)).toEqual({ available: true, command: selected });
    expect((await detectEngine(engine, { env: { PATH: bin, HOME: root, [ACTSPACE_DESKTOP_DATA_ENV]: root } })).available).toBe(false);
    expect((await detectEngine(engine === "codex" ? "claude-code" : "codex")).available).toBe(false);
    await install(join(bin, name));
    await rm(selected);
    expect(await detectEngine(engine)).toMatchObject({ available: false, reason: expect.stringContaining("指定") });
    expect((await detector.detect(engine)).available).toBe(false);
    await install(selected);
    expect((await detector.detect(engine)).command).toBe(selected);
    await writeFile(config, "bad config");
    expect((await detector.detect(engine)).available).toBe(false);
    await writeFile(config, JSON.stringify({ revision: "2" }));
    expect((await detector.detect(engine)).command).toMatch(new RegExp("/bin/" + name + "$"));
  });
}

it("rejects relative commands and invalid paths before launching a process", async () => {
  for (const path of ["codex", "./codex", join(tmpdir(), "codex\0"), join(tmpdir(), "codex\n")]) {
    expect(await checkEngineCommand("codex", path)).toMatchObject({ available: false });
  }
});
