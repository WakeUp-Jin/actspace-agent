import type { ContextTextsConfig } from "./plugin.js";

/** Pure configuration admission: the Host row takes `{}`, a Harness copy takes `{ harnessId }`. */
export function validate(value: unknown): value is ContextTextsConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => key !== "harnessId")) return false;
  return record.harnessId === undefined || (typeof record.harnessId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(record.harnessId) && record.harnessId !== "host");
}
