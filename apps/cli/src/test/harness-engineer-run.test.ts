import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { homePath } from "@actspace/shared";
import { paginateSessionSummaries } from "@actspace/shared/session-list-page";
import { setRuntimeLoaderForTest } from "../runtime-v2/loader";
import { bootCli } from "../runtime-v2/host-adapter";
import { profileService } from "../runtime-v2/profile-service";

beforeEach(() => { setRuntimeLoaderForTest(() => import("@actspace/runtime")); });
afterEach(() => { setRuntimeLoaderForTest(); });

/** 给当前用例用的临时目录，用例结束时删掉。 */
const temp = async (prefix: string) => {
  const dir = await mkdtemp(join(tmpdir(), `actspace-cli-${prefix}-`));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

// 一次完整的 Harness 工程师运行（--mock 模型）：会话带标记、运行目录有三份概览、会话列表看不到它、state.json 记录结束。
it("runs the Harness engineer once with the mock model", async () => {
  const dataRoot = await temp("engineer-data");
  const booted = await bootCli({ settings: await (await import("@actspace/agent-host")).ServiceSettings.readOnly(dataRoot), kind: "cli-run", workspace: await temp("engineer-work"), dataRoot, permissionMode: "default", mock: true });
  try {
    const evolution = profileService(booted.profile, "harness.evolution");
    expect(evolution).toBeDefined();
    const started = await evolution!.runNow();
    expect(started.started).toBe(true);
    const runId = (started as { runId: string }).runId;
    for (let i = 0; i < 800; i++) { if ((await evolution!.overview()).state !== "running") break; await new Promise(resolve => setTimeout(resolve, 50)); }
    const last = await evolution!.lastRunSession();
    expect(last).toMatchObject({ running: false });
    const state = JSON.parse(await readFile(homePath(dataRoot, "harnessEvolutionState"), "utf8"));
    expect(state.lastRun).toMatchObject({ runId, trigger: "manual", sessionId: last!.sessionId, outcome: "completed" });
    expect(state.lastRun.endedAt).toBeDefined();
    const runDir = join(homePath(dataRoot, "harnessEvolutionRuns"), runId);
    expect((await readdir(runDir)).sort()).toEqual(expect.arrayContaining(["history.md", "metrics.md", "overview.md", "sessions.md"]));
    const sessions = profileService(booted.profile, "session.runtime")!;
    const session = sessions.getOpen(last!.sessionId) ?? await sessions.resume(last!.sessionId);
    expect(session.header.harnessEngineer).toEqual({ runId });
    const items = await sessions.list();
    expect(items.map(item => item.sessionId)).toContain(last!.sessionId);
    expect(JSON.stringify(paginateSessionSummaries({ items, indexing: false, failed: 0 }, {}))).not.toContain(last!.sessionId);
  } finally { await booted.profile.shutdown(); }
}, 120_000);
