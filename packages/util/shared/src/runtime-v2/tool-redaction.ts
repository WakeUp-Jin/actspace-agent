import type { RuntimeJsonValue } from "./host-dto";

/** 取开头最多 maxChars 个 UTF-16 单元，不把一个代理对切成两半。 */
export function sliceWholeChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, Math.floor(maxChars));
  if (end > 0) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

const SECRET_KEYS = /^(authorization|api[-_]?key|secret|password|cookie|access[-_]?token|refresh[-_]?token)$/i;
const SECRET_VALUE = /\b(?:sk|key|token)-[A-Za-z0-9_-]{8,}\b/g;

export function redactToolValue(value: RuntimeJsonValue, pointers: readonly string[] = []): RuntimeJsonValue {
  const pointerSet = new Set(pointers);
  return redactAt(value, "", pointerSet);
}

export function redactToolText(value: string): string {
  return value.replace(SECRET_VALUE, "[REDACTED]");
}

/** The same display text for borrowed Bash in reviews and live previews. Redact before truncating. */
export function handCommandPreview(command: string): string {
  return handPreview(command, 4096);
}

export function handIntentPreview(intent: string): string {
  return handPreview(intent, 512);
}

function handPreview(value: string, limit: number): string {
  const text = redactToolText(value);
  const marker = "…[truncated]";
  if (text.length <= limit) return text;
  return sliceWholeChars(text, limit - marker.length) + marker;
}

function redactAt(value: RuntimeJsonValue, path: string, pointers: ReadonlySet<string>): RuntimeJsonValue {
  if (pointers.has(path)) return "[REDACTED]";
  if (typeof value === "string") return redactToolText(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((child, index) => redactAt(child, `${path}/${index}`, pointers));
  const output = new Map<string, RuntimeJsonValue>();
  let nextSuffix: Map<string, number> | undefined;
  for (const [key, child] of Object.entries(value)) {
    // Match policy against the original path. Reserve literal keys even if they occur later.
    const childPath = `${path}/${escapePointer(key)}`;
    const base = redactToolText(key);
    let display = base;
    if (base !== key && (Object.hasOwn(value, base) || output.has(base))) {
      nextSuffix ??= new Map();
      let suffix = nextSuffix.get(base) ?? 2;
      do { display = `${base} (${suffix++})`; } while (Object.hasOwn(value, display) || output.has(display));
      nextSuffix.set(base, suffix);
    }
    output.set(display, SECRET_KEYS.test(key) ? "[REDACTED]" : redactAt(child, childPath, pointers));
  }
  return Object.fromEntries(output);
}

function escapePointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}
