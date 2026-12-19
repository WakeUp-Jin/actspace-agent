import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolExecutionContext } from "@actspace/tool-runtime";
import type { ToolBodyResult } from "@actspace/tool-runtime";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function workspace(): Promise<string> { const root = await mkdtemp(join(tmpdir(), "actspace-v2-node-tools-")); roots.push(root); return root; }
function context(sessionId = "session", notifyAgent?: (content: RuntimeJsonValue) => Promise<void>, workspaceRoot = ""): ToolExecutionContext { return { pluginId: "actspace.filesystem-search", name: "test", callId: "call", sessionId, workspaceRoot, agentRunId: "run", turnId: "turn", stepId: "step", signal: new AbortController().signal, capabilities: { ids: [], has: () => false, get: () => { throw new Error("missing"); } }, reportProgress: () => undefined, createArtifact: async ({ bytes, mediaType }) => ({ artifactId: "artifact", mediaType, size: bytes.byteLength, sha256: "sha" }), defer: () => undefined, ...(notifyAgent === undefined ? {} : { notifyAgent }) }; }
async function invoke(handler: ((args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext) => Promise<ToolBodyResult>) | undefined, args: Readonly<Record<string, RuntimeJsonValue>>, sessionId = "session", notifyAgent?: (content: RuntimeJsonValue) => Promise<void>, workspaceRoot = "") { if (!handler) throw new Error("handler unavailable"); return handler(args, context(sessionId, notifyAgent, workspaceRoot)); }

import { createNodeToolPorts as createNodeToolPorts } from "../node-ports.js";
import { runRipgrep } from "../run-ripgrep.js";
describe("filesystem-search ports", () => {
  it.runIf(process.platform === "win32")("searches from a workspace beyond MAX_PATH without exposing the Windows prefix", async () => {
    const root = join(await workspace(), ...Array(24).fill("项目归档 长目录 2026"));
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "说明.md"), "长路径检索\n");
    const tools = createNodeToolPorts({ workspaceRoot: root });
    expect((await invoke(tools.grep, { pattern: "路径" })).modelOutput).toEqual([{ type: "text", text: "Found 1 match:\n\n说明.md:1:长路径检索" }]);
    expect(JSON.stringify((await invoke(tools.glob, { pattern: "*.md" })).modelOutput)).toContain("说明.md");
  });

  it("reports a missing binary as a failed search and keeps the Host running", async () => {
    const root = await workspace();
    const tools = createNodeToolPorts({ workspaceRoot: root, ripgrepPath: join(root, "missing-ripgrep.exe") });
    for (const method of [tools.grep, tools.glob]) {
      const result = await invoke(method, { pattern: "sample" });
      expect(result).toMatchObject({ status: "failed", failure: { code: "SEARCH_FAILED", message: expect.stringContaining("not found") } });
    }
  });

  it("formats only the filename and preserves Windows paths in matched text", async () => {
    const root = await workspace();
    await mkdir(join(root, "文 档"));
    await writeFile(join(root, "文 档", "路径.md"), "第一行\r\n记录 D:\\资料\\位置:12: 保留\r\n");
    const ports = createNodeToolPorts({ workspaceRoot: root });
    const result = await invoke(ports.grep, { pattern: "记录", path: "文 档/路径.md" });
    expect(result.modelOutput).toEqual([{ type: "text", text: "Found 1 match:\n\n文 档/路径.md:2:记录 D:\\资料\\位置:12: 保留" }]);
    const glob = await invoke(ports.glob, { pattern: "*.md" });
    expect(JSON.stringify(glob)).toContain("文 档/路径.md");
    expect(JSON.stringify(glob)).not.toContain(JSON.stringify(root).slice(1, -1));
  });
  it("keeps grep and glob relative when the workspace root is a directory alias", async () => {
    const parent = await workspace();
    const root = join(parent, "real"), alias = join(parent, "alias");
    await mkdir(root);
    await symlink(root, alias, "junction");
    await writeFile(join(root, "note.md"), "needle\n");
    const ports = createNodeToolPorts({ workspaceRoot: alias });
    const grep = await invoke(ports.grep, { pattern: "needle", path: join(alias, "note.md") });
    expect(grep.modelOutput).toEqual([{ type: "text", text: "Found 1 match:\n\nnote.md:1:needle" }]);
    const glob = await invoke(ports.glob, { pattern: "*.md" });
    expect(glob.modelOutput).toEqual([{ type: "text", text: expect.stringContaining("\n\nnote.md | size:") }]);
  });
  it("reports a ripgrep error even with empty stdout", async () => {
    const root = await workspace();
    const result = await invoke(createNodeToolPorts({ workspaceRoot: root }).grep, { pattern: "[" });
    expect(result).toMatchObject({ status: "failed", failure: { code: "SEARCH_FAILED" } });
  });
  it("searches and globs with bounded, workspace-relative output", async () => {
    const root = await workspace(); await mkdir(join(root, "src")); await writeFile(join(root, "src", "old.ts"), "export const value = 'needle';\n"); await writeFile(join(root, "src", "new.ts"), "export const next = 'needle';\n"); await utimes(join(root, "src", "old.ts"), new Date("2024-01-01"), new Date("2024-01-01")); await utimes(join(root, "src", "new.ts"), new Date("2025-01-01"), new Date("2025-01-01"));
    const ports = createNodeToolPorts({ workspaceRoot: root });
    const grep = await invoke(ports.grep, { pattern: "needle", path: "src", glob: "*.ts" }); expect(JSON.stringify(grep)).toContain("src/old.ts:1:");
    const glob = await invoke(ports.glob, { pattern: "*.ts", path: "src" }); const text = JSON.stringify(glob); expect(text.indexOf("src/new.ts")).toBeLessThan(text.indexOf("src/old.ts"));
  });
  it("searches a directory whose name merely starts with two dots and still rejects paths that leave the workspace", async () => {
    const outer = await workspace(); const root = join(outer, "workspace"); await mkdir(join(root, "..data"), { recursive: true }); await writeFile(join(root, "..data", "note.ts"), "export const value = 'needle';\n"); await writeFile(join(outer, "outside.ts"), "export const value = 'needle';\n");
    const ports = createNodeToolPorts({ workspaceRoot: root });
    const grep = await invoke(ports.grep, { pattern: "needle", path: "..data" }); expect(JSON.stringify(grep)).toContain("..data/note.ts:1:");
    const glob = await invoke(ports.glob, { pattern: "*.ts", path: "..data" }); expect(JSON.stringify(glob)).toContain("..data/note.ts");
    const outside = await invoke(ports.grep, { pattern: "needle", path: ".." });
    expect(outside).toMatchObject({ status: "failed" }); expect(JSON.stringify(outside.modelOutput)).toContain("Path escapes workspace boundary");
  });
});
describe("filesystem-search output decoding", () => {
  it("keeps a multi-byte character whole when ripgrep's output arrives split inside it", async () => {
    const root = await workspace();
    // 代替 rg 的脚本：把一行输出从「中」的三个字节中间切开，分两次写，中间停一下，让两半落在两个数据块里。
    const fakeRipgrep = join(root, "fake-rg.mjs");
    await writeFile(fakeRipgrep, [
      "const bytes = Buffer.from('notes.md:1:中文注释\\n', 'utf8');",
      "const cut = bytes.indexOf(0xe4) + 1;",
      "process.stdout.write(bytes.subarray(0, cut), () => setTimeout(() => process.stdout.write(bytes.subarray(cut)), 100));",
    ].join("\n"));
    const result = await runRipgrep(process.execPath, [fakeRipgrep], root, new AbortController().signal);
    expect(result.exitCode).toBe(0);
    const text = result.stdout;
    expect(text).toContain("notes.md:1:中文注释");
    expect(text).not.toContain("\uFFFD");
  });
});
describe("filesystem-search output cap", () => {
  it("caps grep output at 64,000 characters and tells the model to narrow the search", async () => {
    const root = await workspace();
    // 2,000 个文件各 1 行命中，每行约 100 字符：总输出约 200K，超过上限。
    await Promise.all(Array.from({ length: 2_000 }, (_, i) => writeFile(join(root, `f${String(i).padStart(4, "0")}.ts`), `export const needle_${i} = "${"x".repeat(60)}";\n`)));
    const ports = createNodeToolPorts({ workspaceRoot: root });
    const result = await invoke(ports.grep, { pattern: "needle" });
    const text = (result.modelOutput as { text: string }[])[0].text;
    expect(text.length).toBeLessThan(66_000);
    expect(text).toContain("Output truncated");
    expect(text).toMatch(/narrow/i);
  });
});
