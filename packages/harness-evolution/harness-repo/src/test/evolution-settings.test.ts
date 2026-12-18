import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_HARNESS_EVOLUTION_SETTINGS } from "@actspace/shared";
import { evolutionSettingsFile, readEvolutionSettings, updateEvolutionSettings, writeEvolutionSettings } from "../evolution-settings.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

describe("evolution settings file", () => {
  it("lives at <dataRoot>/harness/evolution/settings.json", async () => {
    expect(evolutionSettingsFile("/data")).toBe("/data/harness/evolution/settings.json");
  });

  it("reads the defaults when the file is missing, unreadable JSON, or not an object", async () => {
    const dataRoot = await tempDir();
    expect(await readEvolutionSettings(dataRoot)).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
    await mkdir(dirname(evolutionSettingsFile(dataRoot)), { recursive: true });
    await writeFile(evolutionSettingsFile(dataRoot), "{ not json");
    expect(await readEvolutionSettings(dataRoot)).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
    await writeFile(evolutionSettingsFile(dataRoot), "[]");
    expect(await readEvolutionSettings(dataRoot)).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
  });

  it("writes and reads back, creating the directory", async () => {
    const dataRoot = await tempDir();
    const settings = { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, schedule: { enabled: false, time: "05:00" } };
    await writeEvolutionSettings(dataRoot, settings);
    expect(JSON.parse(await readFile(evolutionSettingsFile(dataRoot), "utf8"))).toEqual(settings);
    expect(await readEvolutionSettings(dataRoot)).toEqual(settings);
  });

  it("merges a patch, keeps other fields, and refuses a bad patch without touching the file", async () => {
    const dataRoot = await tempDir();
    const first = await updateEvolutionSettings(dataRoot, { evaluation: { trialsPerTask: 4 } });
    expect(first.evaluation.trialsPerTask).toBe(4);
    expect(first.schedule).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS.schedule);
    await expect(updateEvolutionSettings(dataRoot, { evaluation: { place: "cloud" } })).rejects.toThrow("local, modal or daytona");
    expect((await readEvolutionSettings(dataRoot)).evaluation.place).toBe("local");
    const modal = await updateEvolutionSettings(dataRoot, { evaluation: { place: "modal" } });
    expect(modal.evaluation).toMatchObject({ place: "modal", trialsPerTask: 4 });
    expect(modal.evaluation).not.toHaveProperty("cloudConfirmed");
    expect(JSON.parse(await readFile(evolutionSettingsFile(dataRoot), "utf8")).evaluation).not.toHaveProperty("cloudConfirmed");
  });

  it("reads the old place value cloud as modal", async () => {
    const dataRoot = await tempDir();
    await mkdir(dirname(evolutionSettingsFile(dataRoot)), { recursive: true });
    await writeFile(evolutionSettingsFile(dataRoot), JSON.stringify({ schemaVersion: 1, evaluation: { place: "cloud", cloudConfirmed: true } }));
    expect((await readEvolutionSettings(dataRoot)).evaluation.place).toBe("modal");
  });

  it("serializes concurrent updates so neither is lost", async () => {
    const dataRoot = await tempDir();
    await Promise.all([updateEvolutionSettings(dataRoot, { schedule: { time: "01:00" } }), updateEvolutionSettings(dataRoot, { evaluation: { trialsPerTask: 7 } })]);
    const settings = await readEvolutionSettings(dataRoot);
    expect(settings.schedule.time).toBe("01:00");
    expect(settings.evaluation.trialsPerTask).toBe(7);
  });
});
