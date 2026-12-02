import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evolutionStateFile, nextOccurrence, normalizeEvolutionState, readEvolutionState, writeEvolutionState } from "../state.js";

describe("evolution state", () => {
  it("round-trips through state.json and treats a broken file as empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "p5-state-"));
    expect(await readEvolutionState(root)).toEqual({ schemaVersion: 1 });
    const state = { schemaVersion: 1 as const, nextRunAt: "2026-12-03T03:00:00.000Z", missedSchedule: true, lastRun: { runId: "r1", trigger: "manual" as const, startedAt: "2026-12-02T00:00:00.000Z", outcome: "failed" as const, endedAt: "2026-12-02T00:01:00.000Z", error: "x" } };
    await writeEvolutionState(root, state);
    expect(JSON.parse(await readFile(evolutionStateFile(root), "utf8"))).toEqual(state);
    expect(await readEvolutionState(root)).toEqual(state);
    await writeFile(evolutionStateFile(root), "{ not json");
    expect(await readEvolutionState(root)).toEqual({ schemaVersion: 1 });
  });

  it("drops fields of the wrong type", () => {
    expect(normalizeEvolutionState({ lastRun: { runId: 3 }, nextRunAt: "later", missedSchedule: "yes" })).toEqual({ schemaVersion: 1 });
  });

  it("finds the next local HH:mm strictly after now", () => {
    const at = (h: number, m: number) => new Date(2026, 11, 2, h, m, 0, 0).getTime();
    expect(nextOccurrence("03:00", at(2, 0))).toBe(at(3, 0));
    expect(nextOccurrence("03:00", at(3, 0))).toBe(new Date(2026, 11, 3, 3, 0, 0, 0).getTime());
    expect(nextOccurrence("03:00", at(14, 30))).toBe(new Date(2026, 11, 3, 3, 0, 0, 0).getTime());
  });
});
