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
      evaluation: { place: "local", trialsPerTask: 2, datasets: [{ kind: "registry", name: DEFAULT_EVOLUTION_DATASET }] },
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
      evaluation: { place: "daytona", trialsPerTask: 5, datasets: [{ kind: "directory", path: "/tmp/tasks" }, { kind: "registry" }, 3] },
    });
    expect(settings.schedule).toEqual({ enabled: false, time: "07:30" });
    expect(settings.evaluation).toEqual({ place: "daytona", trialsPerTask: 5, datasets: [{ kind: "directory", path: "/tmp/tasks" }] });
  });

  it("reads the old place value cloud as modal and drops the old cloudConfirmed field", () => {
    const settings = normalizeEvolutionSettings({ evaluation: { place: "cloud", cloudConfirmed: true, trialsPerTask: 3 } });
    expect(settings.evaluation.place).toBe("modal");
    expect(settings.evaluation).not.toHaveProperty("cloudConfirmed");
    expect(normalizeEvolutionSettings({ evaluation: { place: "modal" } }).evaluation.place).toBe("modal");
  });

  it("merges a patch and leaves other fields alone", () => {
    const next = applyEvolutionSettingsPatch(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { schedule: { time: "04:15" }, evaluation: { trialsPerTask: 3 } });
    expect(next.schedule).toEqual({ enabled: true, time: "04:15" });
    expect(next.evaluation).toMatchObject({ place: "local", trialsPerTask: 3 });
  });

  it("switches to a cloud provider without any confirmation, and refuses the old values", () => {
    for (const place of ["modal", "daytona"] as const) {
      expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { place } })).toBeUndefined();
      const next = applyEvolutionSettingsPatch(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { place } });
      expect(next.evaluation.place).toBe(place);
      expect(next.evaluation).not.toHaveProperty("cloudConfirmed");
    }
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { place: "cloud" } })).toBe("evaluation.place must be local, modal or daytona");
    expect(evolutionSettingsPatchProblem(DEFAULT_HARNESS_EVOLUTION_SETTINGS, { evaluation: { cloudConfirmed: true } })).toContain("unknown evaluation field cloudConfirmed");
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
