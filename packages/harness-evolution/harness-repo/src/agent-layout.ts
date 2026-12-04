import { randomUUID } from "node:crypto";
import { posix } from "node:path";

/**
 * How one Agent's part of the Harness repository is laid out (design V1-02 §3). One git repository, one `main`:
 *
 * ```
 * agents/<agentId>/harness.yml   this Agent's enabled packages and overrides
 * agents/<agentId>/context/      this Agent's own texts, the last package of its composition
 * bundles/<name>/                the common pool: packages any Agent may enable
 * harness.yml                    the base's profile (before the upgrade migration; empty afterwards)
 * ```
 */
export const BASE_AGENT_ID = "main";
export const AGENT_ID_PATTERN = /^agt_[A-Za-z0-9_-]{1,120}$/;

/** Name of the package made from `agents/<agentId>/context/`. It is not a folder under `bundles/`; no real package may use the name. */
export const AGENT_CONTEXT_BUNDLE = "agent-context";

export function isAgentId(value: string): boolean {
  return AGENT_ID_PATTERN.test(value);
}

/** `main` (or nothing) is the base; anything else must be an Agent id. */
export function isBaseAgent(agentId: string | undefined): agentId is undefined | typeof BASE_AGENT_ID {
  return agentId === undefined || agentId === BASE_AGENT_ID;
}

export function assertAgentId(agentId: string): void {
  if (agentId !== BASE_AGENT_ID && !isAgentId(agentId)) throw new Error(`Agent id "${agentId}" 不合法：要是 main 或者 agt_ 开头的 id。`);
}

/** A fresh id for an Agent that does not exist yet (an edit in a base Session reserves one; the Agent is created on approval). */
export function reserveAgentId(): string {
  return `agt_${randomUUID()}`;
}

export function agentDir(agentId: string): string { return `agents/${agentId}`; }
export function agentProfileFile(agentId: string): string { return `agents/${agentId}/harness.yml`; }
export function agentContextDir(agentId: string): string { return `agents/${agentId}/context`; }

/** The Agent's tag in an edit key: `a` plus ten letters or digits of the id, so two Agents' edits never share a branch or a record. */
export function agentTag(agentId: string): string {
  return `a${agentId.slice(4).replace(/[^A-Za-z0-9]/g, "").toLowerCase().slice(0, 10)}`;
}

/** Edit names are per Agent: the repository-wide key (branch, worktree and record name) is the name behind the Agent's tag. The base keeps its plain names. */
export function editKey(agentId: string | undefined, name: string): string {
  return isBaseAgent(agentId) ? name : `${agentTag(agentId)}-${name}`;
}

/** The name the Agent sees for a record: `displayName`, else the key itself. */
export function editDisplayName(record: { name: string; displayName?: string }): string {
  return record.displayName ?? record.name;
}

/** Whether a record belongs to this Agent (a record without `agentId` is the base's). */
export function editBelongsTo(record: { agentId?: string }, agentId: string | undefined): boolean {
  return (record.agentId ?? BASE_AGENT_ID) === (agentId ?? BASE_AGENT_ID);
}

/**
 * Repo-relative paths as one Agent sees them: `agents/<id>/harness.yml` is `harness.yml`, `agents/<id>/context/…` is the files of
 * the package `agent-context`, other Agents' files and the base's root `harness.yml` are not its business. The base's paths are unchanged.
 */
export function agentView(agentId: string | undefined, path: string): string | undefined {
  if (isBaseAgent(agentId)) return path;
  if (path === "harness.yml") return undefined;
  const own = `agents/${agentId}/`;
  if (path.startsWith("agents/")) {
    if (!path.startsWith(own)) return undefined;
    const rest = path.slice(own.length);
    if (rest === "harness.yml") return "harness.yml";
    if (rest.startsWith("context/")) return `bundles/${AGENT_CONTEXT_BUNDLE}/${rest}`;
    return undefined;
  }
  return path;
}

export function agentViewPaths(agentId: string | undefined, paths: readonly string[]): string[] {
  if (isBaseAgent(agentId)) return [...paths];
  return paths.flatMap(path => agentView(agentId, path) ?? []);
}

/** `agents/<id>/…` → the id; undefined for other paths. */
export function agentOfPath(path: string): string | undefined {
  const first = path.split("/");
  return first[0] === "agents" && first[1] && posix.basename(path) !== "" ? first[1] : undefined;
}
