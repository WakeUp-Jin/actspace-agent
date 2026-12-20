import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
// Load the real Host and Runtime once during collection, outside the first test's timeout.
import { HostAdmin } from "@actspace/agent-host";
import * as runtime from "@actspace/runtime";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { runCommand } from "../runtime-v2/run";

beforeEach(() => { setRuntimeLoaderForTest(async () => runtime); });
afterEach(() => { setRuntimeLoaderForTest(); });

/** A directory for the running test, removed when the test finishes. */
async function temp(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("Runtime v2 CLI candidate", () => {
  it("reports a skipped bundle without logging the plugin exception or multiline names", async () => {
    const root = await temp("actspace-cli-skip-");
    setRuntimeLoaderForTest(async () => ({
      ...runtime,
      async launchApprovedReadOnly({ onSkip }) {
        onSkip("texts", new Error("synthetic-private-marker"));
        onSkip("broken\nsynthetic-private-marker", "synthetic-private-marker");
        throw new Error("end of startup fixture");
      },
    }));
    const output = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(runCommand({ input: "hello", workspace: root, dataDir: root, permissionMode: "default", outputFormat: "json", mock: true }))
        .rejects.toThrow("end of startup fixture");
      expect(output).toHaveBeenCalledWith("Skipped plugin bundle texts during startup.\n");
      expect(JSON.stringify(output.mock.calls)).not.toContain("synthetic-private-marker");
    } finally { output.mockRestore(); }
  });

  it.each(["startup", "shutdown"])("keeps persistent ownership after incomplete %s cleanup", async stage => {
    const root = await mkdtemp(join(tmpdir(), "actspace-cli-cleanup-"));
    const cleanup = new Error("fixture cleanup failed");
    const invalid = Object.assign(new Error("fixture invalid"), { code: "HARNESS_SELECTION_INVALID" });
    setRuntimeLoaderForTest(async () => ({
      ...runtime,
      async bootProfileRuntime(options) {
        if (stage === "startup") throw new runtime.StartupCleanupError(invalid, [cleanup]);
        const profile = await runtime.bootProfileRuntime(options);
        return { ...profile, async shutdown() { await profile.shutdown(); throw cleanup; } };
      },
    }));
    try {
      const onDiagnostic = vi.fn();
      const run = runCommand({ input: "hello", workspace: root, dataDir: root, persist: true,
        permissionMode: "default", outputFormat: "json", mock: true }, { onDiagnostic });
      if (stage === "startup") await expect(run).rejects.toMatchObject({ name: "StartupCleanupError", cause: invalid });
      else {
        expect((await run).ok).toBe(true);
        expect(onDiagnostic).toHaveBeenCalledWith("SHUTDOWN_INCOMPLETE", cleanup.message);
      }
      await expect(new HostAdmin(root, async () => null).open()).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);

  it("keeps default run ephemeral and persists only when requested", async () => {
    const workspace = await temp("actspace-v2-cli-work-"); const dataDir = await temp("actspace-v2-cli-data-");
    const ephemeral = await runCommand({ input: "hello", workspace, dataDir, permissionMode: "default", outputFormat: "json", mock: true });
    expect(ephemeral).toMatchObject({ ok: true, persistent: false, finalText: "Mock ActSpace Agent response." });
    expect(ephemeral).toMatchObject({
      outcome: "completed",
      value: expect.objectContaining({ finalText: "Mock ActSpace Agent response." }),
      snapshot: {
        sessionId: ephemeral.sessionId,
        messages: [{ kind: "user" }, { kind: "assistant" }],
        tools: [],
        pendingInbox: [],
        todos: [],
        delegations: [],
      },
    });
    expect(ephemeral.totalUsage).toEqual(ephemeral.snapshot?.usage);
    expect(ephemeral.messageCount).toBe(ephemeral.snapshot?.messages.length);
    // Ephemeral runs leave even the Harness in the temporary directory.
    expect(await readdir(dataDir)).toEqual([]);
    const persistent = await runCommand({ input: "first", workspace, dataDir, permissionMode: "full-access", permissionModeExplicit: true, outputFormat: "json", mock: true, persist: true });
    expect(persistent.persistent).toBe(true);
    expect(persistent.permissionMode).toBe("full-access");
    const journal = await readFile(join(dataDir, "sessions", persistent.sessionId, "journal.jsonl"), "utf8");
    expect(journal).toContain('"recordKind":"header"');
    expect(journal).toContain('"type":"turn/start"');
    expect(journal).toContain('"type":"permission/mode-set"');
    expect(journal).toContain('"type":"request/header"');
    // 正文流不写日志，只写定稿的消息（agent-spec-live-assistant-stream.md）。
    expect(journal).not.toContain('"type":"assistant/chunk"');
    expect(journal).toContain('"type":"assistant/message"');
    expect(journal).toContain('"type":"session/end-seed"');
    const eventTypes = journal.trim().split("\n").map((line) => JSON.parse(line) as { recordKind?: string; type?: string }).filter((row) => row.recordKind === "event").map((row) => row.type);
    expect(eventTypes).not.toContain("agent/inbox/spliced");
    expect(eventTypes.indexOf("plugin/actspace.agent-service/task")).toBeGreaterThanOrEqual(0);
    expect(eventTypes).toContain("user/message");
    expect(eventTypes.indexOf("user/message")).toBeLessThan(eventTypes.indexOf("turn/start"));
    expect(eventTypes).toContain("plugin/actspace.agent-service/run");
    const resumed = await runCommand({ input: "second", workspace, dataDir, permissionMode: "default", outputFormat: "json", mock: true, resume: persistent.sessionId });
    expect(resumed.sessionId).toBe(persistent.sessionId);
    expect(resumed.permissionMode).toBe("full-access");
    expect(resumed.messageCount).toBeGreaterThan(persistent.messageCount);
    // 连着起三次运行时，CI 上要 25 秒以上。
  }, 60_000);

  it("refuses the retired path variables and points at ACTSPACE_HOME", async () => {
    const workspace = await temp("actspace-v2-cli-work-");
    for (const name of [["ACTSPACE", "DATA", "DIR"].join("_"), ["ACTSPACE", "HARNESS", "HOME"].join("_")]) {
      await expect(runCommand({ input: "hello", workspace, permissionMode: "default", outputFormat: "json", mock: true }, { env: { [name]: "/tmp/old" } }))
        .rejects.toThrow(new RegExp(`${name}.*ACTSPACE_HOME`));
    }
  });

  it("uses ACTSPACE_HOME as the home directory and --data-dir over it", async () => {
    const workspace = await temp("actspace-v2-cli-work-");
    const fromEnv = await temp("actspace-v2-cli-home-"); const explicit = await temp("actspace-v2-cli-data-");
    await runCommand({ input: "hello", workspace, permissionMode: "default", outputFormat: "json", mock: true, persist: true }, { env: { ACTSPACE_HOME: fromEnv } });
    expect(await readdir(join(fromEnv, "sessions"))).toHaveLength(1);
    await runCommand({ input: "hello", workspace, dataDir: explicit, permissionMode: "default", outputFormat: "json", mock: true, persist: true }, { env: { ACTSPACE_HOME: fromEnv } });
    expect(await readdir(join(explicit, "sessions"))).toHaveLength(1);
    expect(await readdir(join(fromEnv, "sessions"))).toHaveLength(1);
  }, 30_000);
});

it.each([{ persist: true }, { resume: "existing" }])("refuses %j before touching a session in a running Host directory", async mode => {
  const dataDir = await temp("actspace-owned-");
  const admin = new HostAdmin(dataDir, async () => null);
  await admin.open();
  try {
    await expect(runCommand({ ...mode, input: "hello", workspace: join(dataDir, "missing"), dataDir,
      permissionMode: "default", outputFormat: "json", mock: true })).rejects.toThrow("服务正在运行，已占用这个数据目录。请先退出服务再重试。");
    expect(await readdir(dataDir)).toEqual(["host-admin"]);
  } finally { await admin.close(); }
});
