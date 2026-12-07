import { realpathSync } from "node:fs";

/**
 * 引擎自己的记录文件免审批读取（规范第 8 节）：只放精确路径。
 * 每个 Agent 一个 Harness，读的人和写的人常常不在同一个 Harness，所以登记表放在进程级（`Symbol.for`），
 * 和 Harness 的加载次数无关。应用重启后，要等这条会话再跑一轮才会重新登记。
 */
const REGISTRY = Symbol.for("actspace.engine-record-paths");
type Entry = { readonly sessionId: string; readonly spaceId?: string; readonly parentSessionId?: string };
type Registry = Map<string, Entry>;

function registry(): Registry {
  const holder = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (holder[REGISTRY] ??= new Map());
}

function realOrSame(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

/** 一条引擎会话开始一轮时登记它的记录文件。 */
export function registerEngineRecord(path: string | undefined, owner: { readonly sessionId: string; readonly spaceId?: string; readonly parentSessionId?: string }): () => void {
  if (!path) return () => undefined;
  const keys = new Set([path, realOrSame(path)]);
  const entry: Entry = { sessionId: owner.sessionId, ...(owner.spaceId === undefined ? {} : { spaceId: owner.spaceId }), ...(owner.parentSessionId === undefined ? {} : { parentSessionId: owner.parentSessionId }) };
  for (const key of keys) registry().set(key, entry);
  return () => { for (const key of keys) if (registry().get(key) === entry) registry().delete(key); };
}

/** 登记过的记录路径里，哪几条能被这条读取的会话免审批读：它自己、同一个 Space 里的其他会话、派出插件形式任务的主会话。 */
export function canReadEngineRecord(canonicalPath: string, reader: { readonly sessionId: string; readonly spaceId?: string }): boolean {
  const entry = registry().get(canonicalPath);
  if (entry === undefined) return false;
  if (entry.sessionId === reader.sessionId) return true;
  if (entry.parentSessionId !== undefined && entry.parentSessionId === reader.sessionId) return true;
  return entry.spaceId !== undefined && entry.spaceId === reader.spaceId;
}

export function clearEngineRecords(): void { registry().clear(); }
