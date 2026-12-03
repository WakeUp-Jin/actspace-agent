import { execFile } from "node:child_process";
import { copyFile, cp, lstat, mkdir, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as nodePath from "node:path";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { resolveSessionWorkspaceRoot, type SessionEventEnvelopeV1, type SessionHeaderV1 } from "@actspace/session-journal";
import { surfaceNode } from "@actspace/shared/runtime-v2";
import { homePath, isLexicallyInside, type EvaluationAbortSignal } from "@actspace/shared";
import { abortError } from "./process.js";

export type ReplayStorage = {
  inspect(sessionId: string): Promise<{ readonly header: SessionHeaderV1 | null; readonly events: readonly SessionEventEnvelopeV1[] }>;
};
export type ReplaySession = { sessionId: string; instruction: string; workspaceRoot: string; model?: string; title?: string };
export class ReplaySkipped extends Error {}
export const WORKSPACE_LIMIT = 200 * 1024 * 1024;
const exec = promisify(execFile);

/** Explicit replay preparation only: at most three complete journals, never on a request/tool path. */
export async function readReplaySession(storage: ReplayStorage, sessionId: string): Promise<ReplaySession> {
  const { header, events } = await storage.inspect(sessionId);
  if (!header) throw new ReplaySkipped("会话不存在或无法读取");
  if (header.harnessEngineer || header.lineage?.origin === "delegation") throw new ReplaySkipped("工程师或子智能体会话没有独立的用户任务");
  // V1：Space 里的会话（协调 Agent 和 Worker）依赖派活、看板和协调上下文，通用回放还原不了；以后另开专用回放入口（V1-02 §8.3）。
  if (header.space) throw new ReplaySkipped("Space 里的会话依赖派活和协调上下文，第一版不回放");
  const messages = events.filter(event => event.type === "user/message" && event.surface?.kind === "append");
  const contents = messages.map(event => surfaceNode(event)?.content);
  const attachmentIndex = contents.findIndex(hasAttachment);
  if (attachmentIndex >= 0) throw new ReplaySkipped(attachmentIndex === 0 ? "首条消息带附件，无法原样回放" : "会话后续消息带附件，无法原样回放");
  const first = contents[0];
  const instruction = messageText(first);
  if (!instruction.trim()) throw new ReplaySkipped("会话没有可回放的首条用户消息");
  const workspaceRoot = resolveSessionWorkspaceRoot(header, events);
  if (!workspaceRoot || !isAbsolute(workspaceRoot)) throw new ReplaySkipped("会话没有可用的工作区路径");
  const model = events.find(event => event.type === "request/header" && typeof object(event.data).model === "string");
  const title = [...events].reverse().find(event => ["session/title", "session/title-set"].includes(event.type));
  return { sessionId, instruction, workspaceRoot, ...(model ? { model: object(model.data).model as string } : {}), ...(typeof object(title?.data).title === "string" ? { title: object(title?.data).title as string } : {}) };
}
function hasAttachment(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasAttachment);
  const part = object(value);
  // Composer persists attachment references before conversion turns images into LLM image blocks.
  if (part.type === "artifact") {
    const artifact = object(part.artifact);
    return typeof artifact.artifactId === "string" && typeof artifact.mediaType === "string";
  }
  return ["image", "image_url", "attachment", "file", "audio", "input_audio"].includes(String(part.type));
}
function messageText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) throw new ReplaySkipped("首条消息不是可回放的纯文本");
  // Structured references need extra context; do not silently flatten away user input.
  if (value.some(part => object(part).type === "file-reference")) throw new ReplaySkipped("首条消息含工作区文件引用，无法原样回放");
  if (value.some(part => object(part).type === "response-excerpt")) throw new ReplaySkipped("首条消息含助手回复批注，无法原样回放");
  if (value.some(part => object(part).type !== "text")) throw new ReplaySkipped("首条消息含结构化引用，无法原样回放");
  return value.map(part => typeof object(part).text === "string" ? object(part).text : "").join("");
}
export function object(value: unknown): Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }

/** Snapshot today's files, excluding symlinks so a replay cannot read outside its workspace. */
export async function copyReplayWorkspace(source: string, destination: string, signal?: EvaluationAbortSignal, limit = WORKSPACE_LIMIT): Promise<{ bytes: number; tracked: boolean }> {
  if (!(await stat(source)).isDirectory()) throw new ReplaySkipped("工作区不是目录");
  const src = resolve(source);
  if (isLexicallyInside(nodePath, src, resolve(destination), { includeRoot: true })) throw new ReplaySkipped("回放输出目录位于工作区内，不能复制");
  let tracked = false;
  let files: string[];
  try {
    await exec("git", ["-C", src, "rev-parse", "--show-toplevel"]);
    tracked = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ReplaySkipped("无法确定工作区是否由 git 跟踪：缺少 git");
  }
  if (tracked) {
    const result = await exec("git", ["-C", src, "ls-files", "-z", "--cached", "--", "."], { maxBuffer: 32 * 1024 * 1024 });
    files = result.stdout.split("\0").filter(Boolean);
  } else files = await listFiles(src, signal);
  let bytes = 0;
  await mkdir(destination, { recursive: true });
  try {
    for (const name of files) {
      if (signal?.aborted) throw abortError();
      const path = resolve(src, name);
      if (!isLexicallyInside(nodePath, src, path, { includeRoot: true })) throw new ReplaySkipped("工作区文件路径超出根目录");
      // Check each ancestor as well: git can track paths whose parent was replaced by a symlink.
      let cursor = path;
      let safe = true;
      while (cursor !== src) {
        const metadata = await lstat(cursor).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
        if (!metadata || metadata.isSymbolicLink()) { safe = false; break; }
        cursor = dirname(cursor);
      }
      if (!safe) continue;
      const metadata = await lstat(path);
      if (!metadata.isFile()) continue;
      bytes += metadata.size;
      if (bytes > limit) throw new ReplaySkipped(`工作区里要复制的文件总大小超过上限 ${Math.round(limit / 1024 / 1024)} MB，未回放`);
      const target = join(destination, name);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(path, target);
    }
    return { bytes, tracked };
  } catch (error) { await rm(destination, { recursive: true, force: true }); throw error; }
}
async function listFiles(root: string, signal?: EvaluationAbortSignal, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if (signal?.aborted) throw abortError();
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, signal, name));
    else if (entry.isFile()) files.push(name);
  }
  return files;
}

/** Both variants get the same original user files; their selection applies each version's context patches. */
export async function snapshotReplayUserContext(dataRoot: string, destination: string, signal?: EvaluationAbortSignal, userHome = homedir()): Promise<string> {
  await mkdir(join(destination, "data"), { recursive: true });
  await mkdir(join(destination, "home"), { recursive: true });
  for (const [source, target] of [
    [homePath(dataRoot, "rules"), "data/AGENTS.md"], [homePath(dataRoot, "skills"), "data/skills"],
    [join(userHome, ".agents/AGENTS.md"), "home/.agents/AGENTS.md"], [join(userHome, ".agents/skills"), "home/.agents/skills"],
    [join(userHome, ".claude/skills"), "home/.claude/skills"],
  ] as const) {
    if (signal?.aborted) throw abortError();
    await mkdir(dirname(join(destination, target)), { recursive: true });
    await cp(source, join(destination, target), { recursive: true, dereference: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  return destination;
}
