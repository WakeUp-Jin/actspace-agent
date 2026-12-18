import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homePath } from "@actspace/shared";
import { runGit } from "./git.js";
import { processState } from "./process-state.js";
import { harnessPaths, headOf } from "./repo.js";

const locks = processState("main-write-locks", () => new Map<string, Promise<unknown>>());

const owner = processState("main-lock-owner", () => new AsyncLocalStorage<{ key: string; active: boolean }>());

/** Host lifecycle writes and evolution merges must never share the main checkout's index concurrently. */
export function withMainRepoWrite<T>(dataRoot: string, operation: () => Promise<T>): Promise<T> {
  const key = resolve(harnessPaths(dataRoot).repo);
  // Approval, activation and merge share the same lock. A later idle callback must reacquire it.
  const current = owner.getStore();
  if (current?.active && current.key === key) return operation();
  const next = (locks.get(key) ?? Promise.resolve()).then(() => {
    const token = { key, active: true };
    return owner.run(token, async () => {
      try { return await operation(); }
      finally { token.active = false; }
    });
  });
  const tail = next.catch(() => undefined).finally(() => { if (locks.get(key) === tail) locks.delete(key); });
  locks.set(key, tail);
  return next;
}

const listeners = processState("main-head-listeners", () => new Map<string, Set<(head: string) => void>>());

export function onMainAdvance(dataRoot: string, listener: (head: string) => void): () => void {
  const key = resolve(dataRoot);
  const set = listeners.get(key) ?? new Set();
  listeners.set(key, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(key);
  };
}

export async function recordMainHead(dataRoot: string, commit: string): Promise<void> {
  const file = homePath(dataRoot, "harnessState", "main-head");
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, commit + "\n");
  await rename(temp, file);
  // A watcher must wait for this write (including cleanup and promotion) to finish.
  owner.exit(() => {
    for (const listener of listeners.get(resolve(dataRoot)) ?? []) listener(commit);
  });
}

export class MainHeadError extends Error {
  override readonly name = "MainHeadError" as const;
}

export function isMainHeadError(value: unknown): value is MainHeadError {
  return typeof value === "object" && value !== null && "name" in value && value.name === "MainHeadError"
    && "message" in value && typeof value.message === "string";
}

export async function recordedMainHead(dataRoot: string): Promise<string> {
  return (await readFile(homePath(dataRoot, "harnessState", "main-head"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  })).trim();
}

export async function verifyMain(dataRoot: string, clean = true): Promise<string> {
  const { repo } = harnessPaths(dataRoot);
  const recorded = await recordedMainHead(dataRoot);
  const actual = await headOf(repo);
  const positions = "main 记录为 " + (recorded || "缺失") + "，当前为 " + (actual || "缺失") + "。";
  if (!actual || recorded !== actual) throw new MainHeadError(positions);
  if ((await runGit(repo, ["symbolic-ref", "-q", "HEAD"], { okCodes: [1] })).stdout.trim() !== "refs/heads/main") {
    throw new MainHeadError(positions + "仓库未检出 main。");
  }
  if (clean) {
    const dirty = (await runGit(repo, ["status", "--porcelain", "-z", "--untracked-files=all"])).stdout.split("\0").filter(Boolean);
    if (dirty.length) throw new MainHeadError(positions + "main 检出目录有没提交的改动：" + dirty.map(line => line.slice(3)).join("、"));
  }
  return actual;
}
