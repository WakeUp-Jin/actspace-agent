import type { SubagentPreset } from "@actspace/shared/runtime-v2";

/** Read-only tools of the `explore` preset (agent-subagent-runtime.md「能力与权限」). */
export const EXPLORE_TOOL_NAMES = Object.freeze(["read_file", "list_directory", "grep", "glob"]);
/**
 * Plugins that register their tools at run time (the desktop's remote-hand proxy tools, one per tool on a connected server).
 * Their read-only tools are added to `explore` when the parent can see them.
 */
export const RUNTIME_TOOL_PLUGIN_IDS: ReadonlySet<string> = new Set(["actspace.tool-remote-hand"]);
/**
 * A tool only reads when every effect it declares reads. The server's own descriptors declare file reads as
 * `{ capabilityId: "filesystem.read", mode: "use" }` (that is how `read_file`, `grep` and `glob` declare them), so that pair counts as a read too.
 */
function isReadEffect(effect: { readonly mode: string; readonly capabilityId?: string }): boolean {
  return effect.mode === "read" || (effect.mode === "use" && effect.capabilityId === "filesystem.read");
}
/** Names of the read-only tools among `definitions` that a run-time plugin registered. */
export function runtimeReadOnlyToolNames(definitions: Iterable<{ readonly name: string; readonly pluginId: string; readonly concurrency: string; readonly effects: readonly { readonly mode: string; readonly capabilityId?: string }[] }>): readonly string[] {
  return [...definitions].filter(definition => RUNTIME_TOOL_PLUGIN_IDS.has(definition.pluginId) && definition.concurrency === "read-only" && definition.effects.every(isReadEffect) && !isSubagentBlockedTool(definition.name)).map(definition => definition.name);
}
/** Every subagent can message its parent. */
export const SUBAGENT_COORDINATION_TOOL_NAMES = Object.freeze(["send_message"]);
/** Tools a subagent never runs: delegation (depth is 1), main-only management, background tasks, plugin development. */
const BLOCKED = new Set(["agent", "agent_fork", "agent_codex", "agent_claude_code", "list_subagent_models", "present", "harness_inspect", "plugin_edit_start", "plugin_edit_copy", "plugin_edit_submit", "plugin_edit_discard"]);

function isBlockedLocalName(name: string): boolean { return BLOCKED.has(name) || name.startsWith("task_"); }
/** A remote proxy tool (`<prefix>__<tool>`) is blocked by the server's own tool name, the same as the local tool of that name. */
export function isSubagentBlockedTool(name: string): boolean {
  if (isBlockedLocalName(name)) return true;
  const at = name.indexOf("__");
  return at > 0 && isBlockedLocalName(name.slice(at + 2));
}

/**
 * The tools a `local` subagent gets, fixed at creation: `general` takes what its parent's mode
 * allows minus the blocked ones, `explore` the four read-only tools plus the read-only run-time tools (`runtimeReadOnly`, e.g. a
 * connected server's `read`/`grep`) that its parent can see; both add `send_message`.
 */
export function subagentToolNames(preset: SubagentPreset, parentAllowed: Iterable<string>, registered: Iterable<string>, runtimeReadOnly: Iterable<string> = []): readonly string[] {
  const available = new Set(registered);
  const allowed = new Set(parentAllowed);
  const base = preset === "explore" ? [...EXPLORE_TOOL_NAMES, ...[...runtimeReadOnly].filter(name => allowed.has(name) && !isSubagentBlockedTool(name))] : [...allowed].filter(name => !isSubagentBlockedTool(name));
  return Object.freeze([...new Set([...base, ...SUBAGENT_COORDINATION_TOOL_NAMES])].filter(name => available.has(name)).sort());
}
