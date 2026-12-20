import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evolutionStateFile, nextOccurrence, normalizeEvolutionState, readEvolutionState, writeEvolutionState } from "../state.js";

describe("evolution state", () => {
  it("round-trips through state.json and treats a broken file as empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "p5-state-"));
    try {
      expect(await readEvolutionState(root)).toEqual({ schemaVersion: 1 });
      const state = { schemaVersion: 1 as const, nextRunAt: "2026-12-03T03:00:00.000Z", missedSchedule: true, lastRun: { runId: "r1", trigger: "manual" as const, startedAt: "2026-12-02T00:00:00.000Z", outcome: "failed" as const, endedAt: "2026-12-02T00:01:00.000Z", error: "x" } };
      await writeEvolutionState(root, state);
      expect(JSON.parse(await readFile(evolutionStateFile(root), "utf8"))).toEqual(state);
      expect(await readEvolutionState(root)).toEqual(state);
      await writeFile(evolutionStateFile(root), "{ not json");
      expect(await readEvolutionState(root)).toEqual({ schemaVersion: 1 });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("serves complete snapshots during frequent reads and replacements", async () => {
    const root = await mkdtemp(join(tmpdir(), "evolution-并发 "));
    try {
      const states = Array.from({ length: 32 }, (_, i) => ({ schemaVersion: 1 as const, nextRunAt: new Date(1_800_000_000_000 + i * 1000).toISOString() }));
      await writeEvolutionState(root, states[0]!);
      for (const state of states) {
        const [before, , after] = await Promise.all([readEvolutionState(root), writeEvolutionState(root, state), readEvolutionState(root)]);
        expect(states).toContainEqual(before);
        expect(states).toContainEqual(after);
      }
      expect(await readEvolutionState(root)).toEqual(states.at(-1));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("leaves the destination intact, cleans the temporary file and releases a failed write", async () => {
    const root = await mkdtemp(join(tmpdir(), "evolution-busy-"));
    const file = evolutionStateFile(root);
    try {
      await mkdir(file, { recursive: true });
      await writeFile(join(file, "marker"), "keep");
      await expect(writeEvolutionState(root, { schemaVersion: 1 })).rejects.toThrow();
      expect(await readFile(join(file, "marker"), "utf8")).toBe("keep");
      await expect(readFile(`${file}.${process.pid}.tmp`)).rejects.toMatchObject({ code: "ENOENT" });
      await rm(file, { recursive: true });
      await writeEvolutionState(root, { schemaVersion: 1, missedSchedule: true });
      expect(await readEvolutionState(root)).toMatchObject({ missedSchedule: true });
    } finally { await rm(root, { recursive: true, force: true }); }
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
