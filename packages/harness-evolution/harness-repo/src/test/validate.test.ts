import { describe, expect, it } from "vitest";
import { parseBundlePackage, parseManifest, parsePatch, parseProfile, type ParseResult } from "../index.js";

function failures<T>(result: ParseResult<T>) {
  if (result.ok) throw new Error(`expected failure, got ${JSON.stringify(result.value)}`);
  return result.failures;
}

const manifest = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: "custom.weather.weather-tools",
  title: "天气",
  description: "查询天气",
  host: { required: ["network"], optional: [] },
  injects: ["tools.runtime"],
  contributions: { services: [], tools: ["weather"], events: [] },
  ...overrides,
}, null, 2);

describe("parseBundlePackage", () => {
  it("accepts a valid package.json", () => {
    const result = parseBundlePackage(`{\n  "name": "weather",\n  "version": "0.1.0",\n  "description": "查询天气",\n  "type": "module"\n}\n`, "bundles/weather/package.json", "weather");
    expect(result).toEqual({ ok: true, value: { name: "weather", version: "0.1.0", description: "查询天气", type: "module" } });
  });

  it("requires \"type\": \"module\" and points at a wrong value", () => {
    const [missing] = failures(parseBundlePackage(`{\n  "name": "weather",\n  "version": "0.1.0",\n  "description": "x"\n}`, "p.json"));
    expect(missing!.message).toContain("type");
    expect(missing!.nextStep).toContain('"type": "module"');
    const [wrong] = failures(parseBundlePackage(`{\n  "name": "weather",\n  "version": "0.1.0",\n  "description": "x",\n  "type": "commonjs"\n}`, "p.json"));
    expect(wrong).toMatchObject({ line: 5 });
    expect(wrong!.message).toContain("commonjs");
  });

  it("rejects a name with uppercase letters, pointing at the line", () => {
    const [failure] = failures(parseBundlePackage(`{\n  "version": "0.1.0",\n  "name": "Weather",\n  "description": "x"\n}\n`, "bundles/Weather/package.json"));
    expect(failure).toMatchObject({ stage: "check", file: "bundles/Weather/package.json", line: 3 });
    expect(failure!.message).toContain("Weather");
  });

  it("rejects a name that differs from the folder", () => {
    const [failure] = failures(parseBundlePackage(`{\n  "name": "weather",\n  "version": "1",\n  "description": "x"\n}`, "bundles/other/package.json", "other"));
    expect(failure).toMatchObject({ file: "bundles/other/package.json", line: 2 });
  });

  it("reports a missing field at the object and broken JSON at its line", () => {
    const [missing] = failures(parseBundlePackage(`{\n  "name": "weather",\n  "version": "1"\n}`, "p.json"));
    expect(missing!.message).toContain("description");
    expect(missing!.line).toBe(1);
    const [broken] = failures(parseBundlePackage(`{\n  "name": "weather",\n  "version": \n}`, "p.json"));
    expect(broken!.message).toContain("JSON");
    expect(broken!.line).toBeGreaterThanOrEqual(3);
  });

  it("rejects unknown fields", () => {
    const [failure] = failures(parseBundlePackage(`{\n  "name": "weather",\n  "version": "1",\n  "description": "x",\n  "main": "index.js"\n}`, "p.json"));
    expect(failure).toMatchObject({ line: 5 });
    expect(failure!.message).toContain("main");
  });
});

describe("parsePatch", () => {
  it("accepts all four operations", () => {
    const text = [
      "- insert: { id: weather-tools, plugin: ./plugins/weather-tools }",
      "- replace: { target: filesystem-read, plugin: ./plugins/my-fs-read }",
      "- disable: browser-tools",
      "- config: { target: weather-tools, config: { unit: celsius } }",
    ].join("\n");
    expect(parsePatch(text, "patch.yml")).toEqual({ ok: true, value: [
      { insert: { id: "weather-tools", plugin: "./plugins/weather-tools" } },
      { replace: { target: "filesystem-read", plugin: "./plugins/my-fs-read" } },
      { disable: "browser-tools" },
      { config: { target: "weather-tools", config: { unit: "celsius" } } },
    ] });
    expect(parsePatch("", "patch.yml")).toEqual({ ok: true, value: [] });
  });

  it("rejects an unknown operation at its line", () => {
    const [failure] = failures(parsePatch("- disable: a\n- remove: b\n", "bundles/x/patch.yml"));
    expect(failure).toMatchObject({ file: "bundles/x/patch.yml", line: 2 });
  });

  it("rejects a plugin path outside ./plugins", () => {
    const [failure] = failures(parsePatch("- insert:\n    id: weather-tools\n    plugin: ../elsewhere\n", "patch.yml"));
    expect(failure).toMatchObject({ line: 3 });
    expect(failure!.message).toContain("./plugins/");
  });

  it("rejects an insert id with uppercase letters", () => {
    const [failure] = failures(parsePatch("- insert:\n    id: WeatherTools\n    plugin: ./plugins/weather-tools\n", "patch.yml"));
    expect(failure).toMatchObject({ line: 2 });
  });

  it("rejects a secret field in config, pointing at the field", () => {
    const text = "- config:\n    target: weather-tools\n    config:\n      unit: celsius\n      nested:\n        apiKey: abc\n";
    const [failure] = failures(parsePatch(text, "patch.yml"));
    expect(failure).toMatchObject({ file: "patch.yml", line: 6 });
    expect(failure!.message).toContain("apiKey");
  });

  it("reports YAML syntax errors with a line", () => {
    const [failure] = failures(parsePatch("- insert: { id: a\n- disable: b\n", "patch.yml"));
    expect(failure!.line).toBeGreaterThanOrEqual(1);
    expect(failure!.stage).toBe("check");
  });

  it("rejects a non-list patch", () => {
    const [failure] = failures(parsePatch("insert: x\n", "patch.yml"));
    expect(failure).toMatchObject({ line: 1 });
  });
});

describe("parseManifest", () => {
  it("accepts a valid manifest, including copiedFrom", () => {
    const result = parseManifest(manifest({ copiedFrom: { plugin: "actspace.fs-read", version: "0.1.0" } }), "m.json", "weather");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.copiedFrom).toEqual({ plugin: "actspace.fs-read", version: "0.1.0" });
  });

  it("accepts a relative .ts entry and rejects paths that leave the plugin folder", () => {
    const withEntry = parseManifest(manifest({ entry: "src/plugin.ts" }), "m.json", "weather");
    expect(withEntry.ok && withEntry.value.entry).toBe("src/plugin.ts");
    for (const entry of ["../plugin.ts", "/abs/plugin.ts", "plugin.js", "src/./plugin.ts"]) {
      const [bad] = failures(parseManifest(manifest({ entry }), "m.json", "weather"));
      expect(bad!.message).toContain("entry");
    }
  });

  it("rejects an id without the custom.<bundle>. prefix", () => {
    const [failure] = failures(parseManifest(manifest({ id: "actspace.weather" }), "bundles/weather/plugins/weather-tools/manifest.json", "weather"));
    expect(failure).toMatchObject({ file: "bundles/weather/plugins/weather-tools/manifest.json", line: 2 });
    expect(failure!.message).toContain("custom.weather.");
  });

  it("rejects a non-string tool name at its line", () => {
    const list = failures(parseManifest(manifest({ contributions: { services: [], tools: ["ok", 3], events: [] } }), "m.json", "weather"));
    expect(list[0]!.message).toContain("contributions.tools");
    expect(list[0]!.line).toBe(18);
  });

  it("rejects a missing host block", () => {
    const text = JSON.stringify({ id: "custom.weather.a", title: "t", description: "d", injects: [], contributions: { services: [], tools: [], events: [] } }, null, 2);
    const [failure] = failures(parseManifest(text, "m.json", "weather"));
    expect(failure!.message).toContain("host");
  });
});

describe("parseProfile", () => {
  it("accepts bundles and overrides, and an empty file", () => {
    const text = "bundles:\n  - weather\n  - my-fs-read\noverrides:\n  - config: { target: weather-tools, config: { unit: celsius } }\n  - disable: browser-tools\n";
    expect(parseProfile(text, "harness.yml")).toEqual({ ok: true, value: {
      bundles: ["weather", "my-fs-read"],
      overrides: [{ config: { target: "weather-tools", config: { unit: "celsius" } } }, { disable: "browser-tools" }],
    } });
    expect(parseProfile("", "harness.yml")).toEqual({ ok: true, value: { bundles: [], overrides: [] } });
  });

  it("rejects a duplicated bundle at the second line", () => {
    const [failure] = failures(parseProfile("bundles:\n  - weather\n  - weather\n", "harness.yml"));
    expect(failure).toMatchObject({ file: "harness.yml", line: 3 });
  });

  it("rejects insert in overrides", () => {
    const [failure] = failures(parseProfile("overrides:\n  - insert: { id: a, plugin: ./plugins/a }\n", "harness.yml"));
    expect(failure).toMatchObject({ line: 2 });
    expect(failure!.message).toContain("patch.yml");
  });

  it("rejects a secret in override config", () => {
    const [failure] = failures(parseProfile("overrides:\n  - config:\n      target: a\n      config:\n        token: x\n", "harness.yml"));
    expect(failure).toMatchObject({ line: 5 });
  });

  it("rejects a bundle name with spaces", () => {
    const [failure] = failures(parseProfile("bundles:\n  - my bundle\n", "harness.yml"));
    expect(failure).toMatchObject({ line: 2 });
  });
});
