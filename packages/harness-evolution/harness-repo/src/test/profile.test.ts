import { describe, expect, it } from "vitest";
import { setProfileBundle } from "../profile.js";
import { INITIAL_PROFILE } from "../repo.js";
import { parseProfile } from "../validate.js";

const bundles = (text: string) => {
  const parsed = parseProfile(text, "harness.yml");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.failures));
  return parsed.value.bundles;
};

describe("setProfileBundle", () => {
  it("enables into the initial profile and appends after the others", () => {
    const one = setProfileBundle(INITIAL_PROFILE, "weather", true);
    expect(bundles(one)).toEqual(["weather"]);
    expect(bundles(setProfileBundle(one, "notes", true))).toEqual(["weather", "notes"]);
  });

  it("disables one bundle and keeps comments and the rest", () => {
    const text = "# 启用的插件包\nbundles:\n  - weather # 天气\n  - notes\noverrides: []\n";
    const next = setProfileBundle(text, "weather", false);
    expect(bundles(next)).toEqual(["notes"]);
    expect(next).toContain("# 启用的插件包");
  });

  it("returns the text unchanged when the bundle is already in that state", () => {
    const text = "bundles:\n  - weather\noverrides: []\n";
    expect(setProfileBundle(text, "weather", true)).toBe(text);
    expect(setProfileBundle(text, "notes", false)).toBe(text);
  });

  it("adds bundles when the key is missing", () => {
    expect(bundles(setProfileBundle("overrides: []\n", "weather", true))).toEqual(["weather"]);
  });
});
