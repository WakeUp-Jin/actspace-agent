import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { bootCli } from "../runtime-v2/host-adapter";
import { runCommand } from "../runtime-v2/run";

beforeEach(() => { setRuntimeLoaderForTest(() => import("@actspace/runtime")); });
afterEach(() => { setRuntimeLoaderForTest(); });

// Removed after the last test: `source` is made in `beforeAll` and read by every test.
const temps: string[] = [];
const temp = async (prefix: string) => {
  const dir = await mkdtemp(join(tmpdir(), `actspace-cli-pinned-${prefix}-`));
  temps.push(dir);
  return dir;
};
afterAll(async () => { await Promise.all(temps.map(dir => rm(dir, { recursive: true, force: true }))); });
let source: string;
let selection: Record<string, unknown> & { executionDigest: string; sharedServices: string[] };

beforeAll(async () => {
  setRuntimeLoaderForTest(() => import("@actspace/runtime"));
  source = await temp("source");
  const booted = await bootCli({ settings: await (await import("@actspace/agent-host")).ServiceSettings.readOnly(source), kind: "cli-run", workspace: await temp("work"), dataRoot: source, permissionMode: "default", mock: true });
  const current = (booted.profile.context.get!("harness.control") as import("@actspace/harness-control").HarnessControl).inspect().current!;
  selection = { ...current.description, executionDigest: current.executionDigest } as typeof selection;
  await booted.profile.shutdown();
}, 60_000);

async function run(file: Record<string, unknown> | string, options: { readonly artifacts?: boolean; readonly dataDir?: string } = {}) {
  const dataDir = options.dataDir ?? await temp("data");
  if (options.artifacts !== false && !options.dataDir) await cp(join(source, "harness", "artifacts"), join(dataDir, "harness", "artifacts"), { recursive: true });
  const harness = join(await temp("file"), "selection.json");
  await writeFile(harness, typeof file === "string" ? file : JSON.stringify(file));
  return runCommand({ input: "hello", workspace: await temp("work"), dataDir, permissionMode: "default", outputFormat: "json", mock: true, harness });
}

it("boots the pinned selection and reports the Harness that ran", async () => {
  const result = await run(selection);
  expect(result).toMatchObject({ ok: true, harness: { harnessId: "main", revision: 1, executionDigest: selection.executionDigest } });
  const { executionDigest: _, ...withoutDigest } = selection;
  expect((await run(withoutDigest)).harness?.executionDigest).toBe(selection.executionDigest);
}, 60_000);

it("refuses instead of falling back to the built-in Harness", async () => {
  const invalid = { name: "CliError", code: "HARNESS_SELECTION_INVALID", exitCode: 3 };
  await expect(run(selection, { artifacts: false })).rejects.toMatchObject({ ...invalid, message: expect.stringContaining("cannot mount") });
  await expect(run({ ...selection, executionDigest: "0".repeat(64) })).rejects.toMatchObject({ ...invalid, message: expect.stringContaining("execution digest differs") });
  await expect(run({ ...selection, sharedServices: [...selection.sharedServices, "unknown.service"] })).rejects.toMatchObject({ ...invalid, message: expect.stringContaining("shared services") });
  await expect(run("not json")).rejects.toMatchObject(invalid);
  await expect(run({ composition: {} })).rejects.toMatchObject(invalid);
  await expect(run(selection, { dataDir: source })).rejects.toMatchObject({ code: "HARNESS_STATE_EXISTS", exitCode: 2 });
}, 60_000);

it("reads only the approved choice for an ordinary run, ignoring pending and leaving approved state unchanged", async () => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const dataRoot = await temp("approved"); const stateRoot = join(dataRoot, "harness", "state"); await mkdir(stateRoot, { recursive: true });
  const choice = { commit: "approved-choice", hostDigest: "test", bundles: {}, hostEntries: [], harnessPatch: { id: "approved", provenance: "test", operations: [{ id: "profile#1", kind: "disable", target: "filesystem-read" }] } };
  const bytes = JSON.stringify({ schemaVersion: 1, approved: choice, pending: { ...choice, commit: "pending-choice", edit: "pending", harnessPatch: undefined }, fallbacks: [], notices: [{ at: new Date().toISOString(), edit: "old", sessionId: "old-session", status: "applied", text: "keep notice" }] });
  const path = join(stateRoot, "approved.json"); await writeFile(path, bytes);
  const booted = await bootCli({ settings: await (await import("@actspace/agent-host")).ServiceSettings.readOnly(dataRoot), kind: "cli-run", workspace: await temp("work"), dataRoot, permissionMode: "default", mock: true });
  try {
    const control = booted.profile.context.get!("harness.control") as import("@actspace/harness-control").HarnessControl;
    expect(control.startupReport()).toMatchObject({ level: "approved", commit: "approved-choice" });
    expect(control.running()?.entries.find(entry => entry.entryId === "filesystem-read")?.enabled).toBe(false);
    expect(await readFile(path, "utf8")).toBe(bytes);
  } finally { await booted.profile.shutdown(); }
}, 60_000);
