import type { ContextFilesConfig } from "./index.js";

/** Pure configuration admission, before reading any artifact files. */
export function validate(value: unknown): value is ContextFilesConfig {
  if (!record(value) || Object.keys(value).some(key => key !== "bundles" && key !== "residentLimit") || (value.bundles !== undefined && !Array.isArray(value.bundles))) return false;
  if (value.residentLimit !== undefined && (typeof value.residentLimit !== "number" || !Number.isSafeInteger(value.residentLimit) || value.residentLimit < 0)) return false;
  return (value.bundles ?? []).every(bundle => record(bundle)
    && Object.keys(bundle).every(key => key === "name" || key === "artifactId")
    && typeof bundle.name === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(bundle.name)
    && typeof bundle.artifactId === "string" && /^sha256-[a-f0-9]{64}$/.test(bundle.artifactId));
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
