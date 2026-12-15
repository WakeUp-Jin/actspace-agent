import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmServiceContract } from "@actspace/llm-service";
import type { SessionEventEnvelopeV1, SessionHeaderV1 } from "@actspace/session-journal";
import { copyReplayWorkspace, readReplaySession, snapshotReplayUserContext } from "../replay-session.js";
import { clipReplayText, compressReplayTrace, judgeReplay, parseReplayJudgement, replayJudgeOrder } from "../replay-judge.js";
import { createReplayTask, readReplayTrials } from "../replay.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function root() { const path = await mkdtemp(join(tmpdir(), "replay-")); roots.push(path); return path; }
const header = { cwd: "/workspace", lineage: null } as SessionHeaderV1;
function event(type: string, data: unknown, seq = 0): SessionEventEnvelopeV1 { return { type, data, seq, time: "2026-12-03T00:00:00Z", surface: type === "user/message" ? { kind: "append" } : null } as SessionEventEnvelopeV1; }
const message = (content: unknown, seq = 0) => event("user/message", { messageId: `m${seq}`, content }, seq);

describe("回放准备", () => {
  it("保留首条原文、模型，并取当前工作区", async () => {
    const events = [event("agent/inbox/spliced", { content: "ignore" }), message("  First\nmessage  "), event("request/header", { model: "original-api-model" }), message("follow up", 3), event("session/workspace-set", { workspaceRoot: "/new-workspace" })];
    const value = await readReplaySession({ inspect: async () => ({ header, events }) }, "s1");
    expect(value).toEqual({ sessionId: "s1", instruction: "  First\nmessage  ", workspaceRoot: "/new-workspace", model: "original-api-model" });
  });
  it.each(["image", "attachment", "image_url"])("含 %s 的会话跳过（包括后续消息）", async type => {
    await expect(readReplaySession({ inspect: async () => ({ header, events: [message("first"), message([{ type, path: "/file" }], 1)] }) }, "s")).rejects.toThrow("附件");
  });
  // Host tasks.submit and desktop toRunContent persist these blocks before context conversion.
  it.each([
    { name: "Host 上传文件", block: { type: "artifact", artifact: { artifactId: "upload-1", mediaType: "application/pdf" }, label: "notes.pdf" } },
    { name: "图片", block: { type: "artifact", artifact: { artifactId: "image-1", mediaType: "image/png" }, label: "image.png" } },
    { name: "Chat 内联文本附件", block: { type: "artifact", artifact: { artifactId: "text-1", mediaType: "text/plain" }, label: "notes.txt", text: "attached text" } },
  ])("$name 的真实 journal 格式识别为附件", async ({ block }) => {
    for (const index of [0, 1]) {
      const events = [...(index ? [message("first")] : []), message([{ type: "text", text: "task" }, block], index)];
      await expect(readReplaySession({ inspect: async () => ({ header, events }) }, "s")).rejects.toThrow(index ? "会话后续消息带附件，无法原样回放" : "首条消息带附件，无法原样回放");
    }
  });
  // @ file mentions and response annotations use the shared composer-content block contract.
  it.each([
    { name: "@ 文件引用", block: { type: "file-reference", relativePath: "src/index.ts", displayName: "index.ts" }, reason: "首条消息含工作区文件引用，无法原样回放" },
    { name: "回复批注", block: { type: "response-excerpt", annotationId: "annotation-1", assistantMessageId: "v2-2", selectedText: "answer", startOffset: 0, endOffset: 6, prefixContext: "", suffixContext: "", comment: "please clarify" }, reason: "首条消息含助手回复批注，无法原样回放" },
    { name: "未知结构化引用", block: { type: "future-reference", value: "reference" }, reason: "首条消息含结构化引用，无法原样回放" },
  ])("$name 不会静默丢失，且保留准确原因", async ({ block, reason }) => {
    await expect(readReplaySession({ inspect: async () => ({ header, events: [message([{ type: "text", text: "task" }, block])] }) }, "s")).rejects.toThrow(reason);
  });
  it("纯文本块原样保留，不误报为附件或引用", async () => {
    const content = [{ type: "text", text: "  First\n" }, { type: "text", text: "message  " }];
    await expect(readReplaySession({ inspect: async () => ({ header, events: [message(content)] }) }, "s")).resolves.toMatchObject({ instruction: "  First\nmessage  " });
  });
  it("缺失、工程师及子智能体会话不可回放", async () => {
    for (const value of [null, { ...header, harnessEngineer: { runId: "r" } }, { ...header, lineage: { origin: "delegation" } }]) {
      await expect(readReplaySession({ inspect: async () => ({ header: value as SessionHeaderV1 | null, events: [message("x")] }) }, "s")).rejects.toThrow();
    }
  });
  it("Space 里的会话第一版不回放", async () => {
    for (const role of ["coordinator", "worker"] as const) {
      await expect(readReplaySession({ inspect: async () => ({ header: { ...header, space: { spaceId: "spc_1", role } } as SessionHeaderV1, events: [message("x")] }) }, "s")).rejects.toThrow(/Space/);
    }
  });
  it("git 只复制已跟踪的普通文件，忽略外链和未跟踪文件", async () => {
    const path = await root(); const source = join(path, "workspace"); await mkdir(source);
    execFileSync("git", ["init", "-q", source]);
    await writeFile(join(source, "tracked.txt"), "current contents"); await writeFile(join(source, "untracked.txt"), "private");
    const outside = join(path, "outside");
    const link = join(source, "link");
    if (process.platform === "win32") {
      // Track the child before replacing its parent with a directory junction.
      // Git for Windows would otherwise follow the junction during add.
      await mkdir(link);
      await writeFile(join(link, "entry"), "tracked");
      execFileSync("git", ["-C", source, "add", "tracked.txt", "link/entry"]);
      await rm(join(link, "entry"));
      await mkdir(outside);
      await writeFile(join(outside, "entry"), "outside");
      await rm(link, { recursive: true });
      await symlink(outside, link, "junction");
    } else {
      await symlink(outside, link);
      execFileSync("git", ["-C", source, "add", "tracked.txt", "link"]);
    }
    const target = join(path, "copy");
    expect(await copyReplayWorkspace(source, target)).toEqual({ bytes: 16, tracked: true });
    expect(await readdir(target)).toEqual(["tracked.txt"]);
  });
  it("非 git 工作区复制全部普通文件，超过上限清掉半成品", async () => {
    const path = await root(); const source = join(path, "source"); await mkdir(source);
    await writeFile(join(source, "a"), "123456");
    await expect(copyReplayWorkspace(source, join(path, "large"), undefined, 5)).rejects.toThrow("超过");
    await expect(readdir(join(path, "large"))).rejects.toThrow();
    expect(await copyReplayWorkspace(source, join(path, "copy"))).toEqual({ bytes: 6, tracked: false });
  });
  it("题目原文不变，没有判分器，Dockerfile 复制工作区", async () => {
    const path = await root(); const source = join(path, "source"); await mkdir(source); await writeFile(join(source, "a"), "a");
    const task = join(path, "task");
    await createReplayTask({ sessionId: "s", instruction: " exact\n task ", workspaceRoot: source }, task);
    expect(await readFile(join(task, "instruction.md"), "utf8")).toBe(" exact\n task ");
    expect(await readFile(join(task, "environment/Dockerfile"), "utf8")).toContain("FROM ubuntu:24.04");
    expect(await readdir(task)).not.toContain("tests");
  });
  it("全局规则、所有来源的 Skill 和符号链接 Skill 都复制到对应目录", async () => {
    const path = await root(); const data = join(path, "data"); const home = join(path, "home");
    for (const dir of [data, join(home, ".agents/skills"), join(home, ".claude/skills/s"), join(path, "external")]) await mkdir(dir, { recursive: true });
    await writeFile(join(data, "AGENTS.md"), "data rule"); await writeFile(join(home, ".agents/AGENTS.md"), "home rule");
    await writeFile(join(home, ".claude/skills/s/SKILL.md"), "claude skill"); await writeFile(join(path, "external/SKILL.md"), "linked skill");
    await symlink(join(path, "external"), join(home, ".agents/skills/linked"), "junction");
    const target = await snapshotReplayUserContext(data, join(path, "context"), undefined, home);
    expect(await readFile(join(target, "data/AGENTS.md"), "utf8")).toBe("data rule");
    expect(await readFile(join(target, "home/.agents/AGENTS.md"), "utf8")).toBe("home rule");
    expect(await readFile(join(target, "home/.agents/skills/linked/SKILL.md"), "utf8")).toBe("linked skill");
  });
});
describe("匿名判定", () => {
  it("甲乙交换后改善/变差的含义保持一致", () => {
    expect(replayJudgeOrder(() => 0)).toEqual(["current", "candidate"]);
    expect(replayJudgeOrder(() => 1)).toEqual(["candidate", "current"]);
    for (const [choice, order] of [["乙更好", ["current", "candidate"]], ["甲更好", ["candidate", "current"]]] as const) expect(parseReplayJudgement(JSON.stringify({ choice, reason: "better" }), order).verdict).toBe("improved");
    expect(parseReplayJudgement('{"choice":"甲更好","reason":"bad"}', ["current", "candidate"]).verdict).toBe("worse");
    expect(parseReplayJudgement('{"choice":"没看出区别","reason":"same"}', ["candidate", "current"]).verdict).toBe("same");
    expect(parseReplayJudgement("bad", ["current", "candidate"]).verdict).toBe("unknown");
  });
  it("总长度有硬上限、保留头尾，工具调用只占一行", async () => {
    const path = await root(); const trace = join(path, "trace.jsonl"); const final = join(path, "final.md");
    const events = [message("task"), event("request/system-prompt", { text: "SNAPSHOT_SECRET".repeat(5000) }), event("tool/call", { callId: "c", name: "bash", args: { command: "ls" } }), event("tool/result", { callId: "c", status: "completed", modelOutput: "file.txt" })];
    await writeFile(trace, events.map(e => JSON.stringify(e)).join("\n")); await writeFile(final, "final answer");
    const text = await compressReplayTrace(trace, final);
    expect(text).not.toContain("SNAPSHOT_SECRET"); expect(text).toContain("bash"); expect(text).toContain("final answer");
    expect(text.split("\n").find(line => line.includes("bash"))).toContain("completed");
    await writeFile(final, "HEAD" + "x".repeat(50000) + "TAIL");
    const clipped = await compressReplayTrace(trace, final, 800);
    expect(clipped.length).toBe(800); expect(clipped).toContain("task"); expect(clipped.endsWith("TAIL")).toBe(true);
    expect(clipReplayText("long", 0)).toBe("");
  });
  it("utility 辅助请求没有 sessionId，读登记表并释放请求", async () => {
    const release = vi.fn(); const prepareAsync = vi.fn(async () => ({ dispatch: async function* () { yield { type: "text-delta", text: '{"choice":"乙更好","reason":"fixed"}' }; }, release }));
    const getText = vi.fn(() => "registered prompt");
    const result = await judgeReplay({ llm: { prepareAsync } as unknown as LlmServiceContract, getText, reason: "problem", task: "task", traces: { current: "old", candidate: "new" }, signal: new AbortController().signal, random: () => 0 });
    expect(result.verdict).toBe("improved"); expect(getText).toHaveBeenCalledWith("prompt/replay-judge", expect.objectContaining({ trace_a: "old", trace_b: "new" }));
    expect(prepareAsync.mock.calls[0]?.[0]).toMatchObject({ routeId: "utility", model: "default" });
    expect(prepareAsync.mock.calls[0]?.[0]).not.toHaveProperty("sessionId"); expect(release).toHaveBeenCalledOnce();
  });
});
it("无奖励的 Harbor 结果也能读取两版轨迹", async () => {
  const path = await root(); await writeFile(join(path, "result.json"), JSON.stringify({ finished_at: "done" }));
  for (const variant of ["current", "candidate"]) {
    const dir = join(path, variant); await mkdir(join(dir, "agent"), { recursive: true });
    await writeFile(join(dir, "result.json"), JSON.stringify({ config: { agent: { kwargs: { variant } } }, verifier_result: null }));
    await writeFile(join(dir, "agent/result.json"), JSON.stringify({ status: "completed" }));
    await writeFile(join(dir, "agent/trace.jsonl"), ""); await writeFile(join(dir, "agent/final-response.md"), "");
  }
  expect((await readReplayTrials(path)).candidate.tracePath).toBe(join(path, "candidate/agent/trace.jsonl"));
});
