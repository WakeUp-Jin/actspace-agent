import { expect, it } from "vitest";
import { DEFAULT_CONTEXT_FILES_CONFIG } from "../index.js";
import { manifest } from "../manifest.js";
import { validate } from "../validate.js";

const bundle = { name: "context-checks", artifactId: `sha256-${"a".repeat(64)}` };

it("declares the pure validator and accepts default and replaced configuration", () => {
  expect(manifest.behaviors[0]!.contracts?.configValidator).toBe("./validate.js");
  expect(validate(DEFAULT_CONTEXT_FILES_CONFIG)).toBe(true);
  expect(validate({})).toBe(true);
  expect(validate({ residentLimit: 8000 })).toBe(true);
  expect(validate({ bundles: [bundle] })).toBe(true);
  expect(validate({ bundles: [bundle], residentLimit: 0 })).toBe(true);
  expect(validate({ bundles: [bundle], residentLimit: 8000 })).toBe(true);
});

it.each([
  null, [], { bundles: null }, { bundles: {} }, { bundles: [null] }, { bundles: [{}] },
  { bundles: [{ ...bundle, name: "../escape" }] },
  { bundles: [{ ...bundle, artifactId: "/tmp/artifact" }] },
  { bundles: [{ ...bundle, artifactId: "sha256-invalid" }] },
  { bundles: [{ ...bundle, path: "/tmp/artifact" }] },
  ...[-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, "8000", null].map(residentLimit => ({ bundles: [bundle], residentLimit })),
  { bundles: [], alwaysOnLimit: 8000 },
])("rejects malformed configuration %#", value => {
  expect(validate(value)).toBe(false);
});
