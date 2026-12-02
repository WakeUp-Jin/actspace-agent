/** Proxy tool naming (设计：agent-core-seed-and-hand.md 7.2). */
export const PROXY_NAME_SEPARATOR = "__" as const;
export const MAX_TOOL_NAME_LENGTH = 64;
export const MAX_PREFIX_LENGTH = 16;
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

/** `<prefix>__<tool>`. */
export function proxyToolName(prefix: string, tool: string): string { return `${prefix}${PROXY_NAME_SEPARATOR}${tool}`; }

export type ProxyNameCheck =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: "too-long" | "invalid-name"; readonly name: string };

/** A tool whose proxy name is over 64 characters (or not a legal tool name) is not handed to the model; the settings list marks it. */
export function checkProxyToolName(prefix: string, tool: string): ProxyNameCheck {
  const name = proxyToolName(prefix, tool);
  if (!TOOL_NAME_PATTERN.test(name)) return { ok: false, reason: "invalid-name", name };
  if (name.length > MAX_TOOL_NAME_LENGTH) return { ok: false, reason: "too-long", name };
  return { ok: true, name };
}

/** Splits a proxy name at the first `__`. The prefix never contains `_` (see `makeServerPrefix`). */
export function splitProxyToolName(name: string): { readonly prefix: string; readonly tool: string } | undefined {
  const at = name.indexOf(PROXY_NAME_SEPARATOR);
  if (at <= 0 || at + PROXY_NAME_SEPARATOR.length >= name.length) return undefined;
  return { prefix: name.slice(0, at), tool: name.slice(at + PROXY_NAME_SEPARATOR.length) };
}

function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "-") start++;
  while (end > start && value[end - 1] === "-") end--;
  return value.slice(start, end);
}

/**
 * The prefix a server gets when it is paired: lowercase letters, digits and `-` of its name, at most 16 characters,
 * different from `taken`. A name that leaves nothing gets `h1`, `h2`, ... It never changes afterwards, so history keeps matching.
 */
export function makeServerPrefix(serverName: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = trimDashes(trimDashes(serverName.toLowerCase().replace(/[^a-z0-9-]+/g, "")).slice(0, MAX_PREFIX_LENGTH));
  if (base === "") {
    for (let index = 1; ; index++) if (!used.has(`h${index}`)) return `h${index}`;
  }
  if (!used.has(base)) return base;
  for (let index = 2; ; index++) {
    const suffix = `-${index}`;
    const candidate = `${trimDashes(base.slice(0, MAX_PREFIX_LENGTH - suffix.length))}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}
