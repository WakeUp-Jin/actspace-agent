import { describe, expect, it } from "vitest";
import {
  DEFAULT_EVOLUTION_DATASET,
  DEFAULT_HARNESS_EVOLUTION_SETTINGS,
  applyEvolutionSettingsPatch,
  evolutionSettingsPatchProblem,
  normalizeEvolutionSettings,
} from "../harness-evolution-settings";
import { evolutionDecideProblem } from "../harness-evolution";

describe("evolution settings", () => {
  it("defaults to a 03:00 schedule, local evaluation, 2 trials and the sample dataset", () => {
    expect(DEFAULT_HARNESS_EVOLUTION_SETTINGS).toEqual({
      schemaVersion: 1,
      schedule: { enabled: true, time: "03:00" },
      evaluation: { place: "local", trialsPerTask: 2, datasets: [{ kind: "registry", name: DEFAULT_EVOLUTION_DATASET }], cloudConfirmed: false },
    });
  });

  it("uses the defaults for anything missing, malformed or out of range", () => {
    expect(normalizeEvolutionSettings(undefined)).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
    expect(normalizeEvolutionSettings("nope")).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
    expect(normalizeEvolutionSettings({ schedule: { enabled: "yes", time: "25:00" }, evaluation: { place: "moon", trialsPerTask: 0 } })).toEqual(DEFAULT_HARNESS_EVOLUTION_SETTINGS);
  });

  it("keeps valid fields, drops bad dataset entries, and tolerates unknown extra fields", () => {
    const settings = normalizeEvolutionSettings({
      extra: 1,
      schedule: { enabled: false, time: "07:30" },
      evaluation: { place: "cloud", trialsPerTask: 5, cloudConfirmed: true, datasets: [{ kind: "directory", path: "/tmp/tasks" }, { kind: "registry" }, 3] },
    });
    expect(settings.schedule).toEqual({ enabled: false, time: "07:30" });
    expect(settings.evaluation).toEqual({ place: "cloud", trialsPerTask: 5, cloudConfirmed: true, datasets: [{ kind: "directory", path: "/tmp/tasks" }] });
  });

  it("merges a patch and leaves other fields alone", () => {
    const next = applyEvolutionSettingsPatch(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { schedule: { time: "04:15" }, evaluation: { trialsPerTask: 3 } });
    expect(next.schedule).toEqual({ enabled: true, time: "04:15" });
    expect(next.evaluation).toMatchObject({ place: "local", trialsPerTask: 3, cloudConfirmed: false });
  });

  it("refuses to switch to the cloud before the notice is confirmed, allows it with confirmation", () => {
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { place: "cloud" } })).toContain("cloud notice");
    expect(() => applyEvolutionSettingsPatch(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { place: "cloud" } })).toThrow("cloud notice");
    const confirmed = applyEvolutionSettingsPatch(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { place: "cloud", cloudConfirmed: true } });
    expect(confirmed.evaluation.place).toBe("cloud");
    expect(applyEvolutionSettingsPatch(confirmed, { evaluation: { place: "local" } }).evaluation.cloudConfirmed).toBe(true);
    expect(evolutionSettingsPatchProblem(confirmed, { evaluation: { place: "cloud" } })).toBeUndefined();
  });

  it("names the bad patch field", () => {
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, null)).toContain("object");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { foo: 1 })).toContain("foo");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { schedule: { time: "9:00" } })).toContain("HH:mm");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { schedule: { enabled: 1 } })).toContain("schedule.enabled");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { trialsPerTask: 11 } })).toContain("trialsPerTask");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { datasets: [{ kind: "x" }] } })).toContain("datasets");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { bogus: 1 } })).toContain("bogus");
  });
});

describe("evolutionDecideProblem", () => {
  it("accepts approve and reject (with an optional reason) and names bad input", () => {
    expect(evolutionDecideProblem("edit-1", "approve", undefined)).toBeUndefined();
    expect(evolutionDecideProblem("edit-1", "reject", "不需要")).toBeUndefined();
    expect(evolutionDecideProblem("", "approve", undefined)).toContain("id");
    expect(evolutionDecideProblem("edit-1", "maybe", undefined)).toContain("decision");
    expect(evolutionDecideProblem("edit-1", "approve", "why")).toContain("reject");
    expect(evolutionDecideProblem("edit-1", "reject", "x".repeat(501))).toContain("500");
  });
});
