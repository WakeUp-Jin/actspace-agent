import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTSPACE_DESKTOP_DATA_ENV } from "@actspace/shared";
import { createEngineDetector, listModels, startEngine, watchEnginePath } from "@actspace/engine-driver";
import { expect, it, vi } from "vitest";
import { enginePaths } from "../engine-paths";

it.skipIf(process.platform === "win32")("validates the picker choice before replacing a live desktop preference", async () => {
  const root = await mkdtemp(join(tmpdir(), "desktop engines-"));
  const bin = join(root, "bin");
  const selected = join(root, "Claude Code");
  const incorrect = join(root, "other");
  const fake = join(process.cwd(), "../../packages/external-engine/engine-driver/src/test/fixtures/fake-claude.mjs");
  const changed = vi.fn();
  let stop: (() => void) | undefined;
  try {
    await mkdir(bin);
    await writeFile(selected, `#!/bin/sh
if [ "$1" = "--version" ]; then echo '1.0 (Claude Code)'; exit; fi
exec "${process.execPath}" "${fake}" "$@"
`, { mode: 0o700 });
    await writeFile(incorrect, "#!/bin/sh\necho 'codex-cli 1.0'\n", { mode: 0o700 });
    const shell = join(root, "shell");
    await writeFile(shell, '#!/bin/sh\necho "$PATH"\n', { mode: 0o700 });
    vi.stubEnv(ACTSPACE_DESKTOP_DATA_ENV, root);
    vi.stubEnv("HOME", root);
    vi.stubEnv("SHELL", shell);
    vi.stubEnv("NVM_DIR", undefined);
    vi.stubEnv("PATH", bin);
    stop = await watchEnginePath("claude-code", changed);
    const pick = vi.fn().mockResolvedValueOnce(selected).mockResolvedValueOnce(undefined).mockResolvedValueOnce(incorrect);
    const paths = enginePaths(root, pick);
    const detector = createEngineDetector();
    expect((await detector.detect("claude-code")).available).toBe(false);
    expect(await paths.select("claude-code")).toEqual({ state: { custom: true, path: selected } });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect((await detector.detect("claude-code")).command).toBe(selected);
    expect(await paths.select("claude-code")).toEqual({ canceled: true });
    expect(await paths.select("claude-code")).toMatchObject({ error: expect.stringContaining("Claude Code") });
    expect(await enginePaths(root, pick).get("claude-code")).toMatchObject({ custom: true, path: selected });
    expect((await listModels("claude-code")).map(model => model.id)).toContain("opus");
    const driver = await startEngine("claude-code", { cwd: root, permission: "ask" });
    try { expect(driver.externalId).toBeTruthy(); } finally { await driver.close(); }
    await rm(selected);
    expect(await paths.get("claude-code")).toMatchObject({ custom: true, path: selected, reason: expect.stringContaining("指定") });
    expect(await paths.reset("claude-code")).toMatchObject({ custom: false });
    expect((await detector.detect("claude-code")).available).toBe(false);
  } finally {
    stop?.();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
