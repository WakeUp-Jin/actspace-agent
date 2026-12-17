import { mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostReadableFiles, HostWritableRoots, materializeToolArguments, type ToolExecutionContext, type ToolRuntime } from "@actspace/tool-runtime";
import type { SubmitResult } from "@actspace/harness-repo";
import { apply, type PluginEditsPort } from "../plugin.js";
import { PluginEditRoots } from "../roots.js";
import { fakeContextTexts } from "./context-fixture.js";
import { manifest } from "../manifest.js";
import { parseSubmitInput, formatSubmit, PLUGIN_EDIT_TOOL_NAMES } from "../tools.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

type Calls = { name: string; input: unknown; context: unknown }[];

function fakePort(roots = new PluginEditRoots(), overrides: Partial<PluginEditsPort> = {}): { port: PluginEditsPort; calls: Calls } {
  const calls: Calls = [];
  const record = (name: string) => (input: unknown, context: unknown) => { calls.push({ name, input, context }); };
  const port: PluginEditsPort = {
    roots,
    inspect: async (input, context) => { record("inspect")(input, context); return { query: "edits", edits: [] }; },
    start: async (input, context) => {
      record("start")(input, context);
      return { record: { schemaVersion: 2, name: input.name, purpose: input.purpose, branch: `edit/${input.name}`, worktree: `/w/${input.name}`, baseCommit: "abc123", sessionId: context.sessionId, status: "editing" }, existing: false, repo: "/repo", agentDirectory: "agents/agt_x" };
    },
    copy: async (input, context) => { record("copy")(input, context); return ["bundles/x/plugins/a/manifest.json"]; },
    submit: async (input, context) => { record("submit")(input, context); return { application: "applied", effective: "next-step", commit: "def456", summary: "新增插件包 x", purpose: "查天气\n并且按城市分组", nextStep: "已生效。" }; },
    discard: async (input, context) => { record("discard")(input, context); return { archiveRef: `refs/archive/${input.name}-1`, commit: "999" }; },
    ...overrides,
  };
  return { port, calls };
}

type Registration = Parameters<ToolRuntime["register"]>[0];
type Mounted = { registered: Registration[]; writable: HostWritableRoots; readable: HostReadableFiles; dispose: () => Promise<void>; call: (name: string, args: Record<string, unknown>) => Promise<any> };

/** Mounts the entry on a recording tool registry and real file access lists. */
function mount(port: PluginEditsPort | undefined): Mounted {
  const registered: Registration[] = [];
  const tools = {
    register: (input: Registration) => {
      registered.push(input);
      return { registration: { definition: input.definition }, beginDrain: () => {}, dispose: async () => { registered.splice(registered.indexOf(input), 1); } };
    },
  };
  const writable = new HostWritableRoots();
  const readable = new HostReadableFiles();
  const services: Record<string, unknown> = {
    "context.texts": fakeContextTexts(), "tools.runtime": tools, "actspace.host.agent": port ? { pluginEdits: port } : {},
    "actspace.host-writable-roots": writable, "actspace.host-readable-files": readable,
  };
  let cleanup: () => Promise<void> = async () => {};
  apply({ get: (name: string) => services[name], provide: () => {}, effect: (fn: () => () => Promise<void>) => { cleanup = fn(); } } as never);
  const context = { sessionId: "session-1", callId: "call-1", agentRunId: "run-1", signal: new AbortController().signal } as unknown as ToolExecutionContext;
  const call = (name: string, args: Record<string, unknown>) => registered.find((item) => item.definition.name === name)!.executor.execute(args as never, context);
  return { registered, writable, readable, dispose: () => cleanup(), call };
}

describe("plugin edit tools", () => {
  it("registers exactly the five tools, Agent mode only, and the manifest names the same five", async () => {
    const { port } = fakePort();
    const m = mount(port);
    const definitions = m.registered.map((item) => item.definition);
    expect(definitions.map((definition) => definition.name).sort()).toEqual([...PLUGIN_EDIT_TOOL_NAMES].sort());
    expect(definitions.every((definition) => definition.modes.length === 1 && definition.modes[0] === "agent")).toBe(true);
    expect(definitions.find((definition) => definition.name === "harness_inspect")!.effects).toEqual([]);
    expect([...manifest.contributions.tools!].sort()).toEqual([...PLUGIN_EDIT_TOOL_NAMES].sort());
    expect(manifest.display?.title).toBe("插件编写");
    await m.dispose();
    expect(m.registered).toEqual([]);
  });

  it("describes both copy defaults and reports each actual bundle directory once", async () => {
    const { port } = fakePort(undefined, { copy: async () => [
      "bundles/ax-tune/plugins/a/manifest.json", "bundles/ax-tune/patch.yml", "agents/agt_x/harness.yml", "bundles/ax-weather/",
    ] });
    const m = mount(port);
    const definition = m.registered.find(item => item.definition.name === "plugin_edit_copy")!.definition;
    expect(definition.inputSchema).toMatchObject({ properties: { bundle: { description: expect.stringMatching(/<Agent 标签>-<修改名>.*<Agent 标签>-<原包名>/) } } });
    const text = (await m.call("plugin_edit_copy", { name: "tune", copy: ["filesystem-read", "bundle:weather"] })).modelOutput[0].text as string;
    expect(text.split("\n").filter(line => line.startsWith("目标目录"))).toEqual(["目标目录：bundles/ax-tune/", "目标目录：bundles/ax-weather/"]);
    expect(text).toContain("bundles/ax-tune/plugins/a/manifest.json");
    await m.dispose();
  });

  it("passes parsed input and the call context to the Host port", async () => {
    const { port, calls } = fakePort();
    const m = mount(port);
    expect(await m.call("harness_inspect", { query: "edits" })).toMatchObject({ status: "completed", modelOutput: [{ type: "json", value: { query: "edits", edits: [] } }] });
    const started = await m.call("plugin_edit_start", { name: "weather", purpose: "查天气" });
    expect(started.status).toBe("completed");
    expect(started.modelOutput[0].text).toContain("/w/weather");
    expect(started.modelOutput[0].text).toContain("abc123");
    for (const part of ["/repo", "edit/weather", "agents/agt_x", "AGENTS.md"]) expect(started.modelOutput[0].text).toContain(part);
    const copied = await m.call("plugin_edit_copy", { name: "weather", copy: ["filesystem-read"] });
    expect(copied.modelOutput[0].text).toContain("bundles/x/plugins/a/manifest.json");
    const submitted = (await m.call("plugin_edit_submit", { name: "weather", summary: "加工具" })).modelOutput[0].text as string;
    expect(submitted).toContain("application: applied");
    // The edit name is the first line: the approval card matches it against the result notice's `taskId`.
    expect(submitted.split("\n")[0]).toBe("修改名：weather");
    // The purpose goes into the result text as one line, so a reloaded history still shows what the edit was for.
    expect(submitted.split("\n")).toContain("目的：查天气 并且按城市分组");
    expect((await m.call("plugin_edit_discard", { name: "weather", reason: "不要了" })).modelOutput[0].text).toContain("refs/archive/weather-1");
    expect(calls.map((call) => [call.name, call.input])).toEqual([
      ["inspect", { query: "edits" }],
      ["start", { name: "weather", purpose: "查天气" }],
      ["copy", { name: "weather", copy: ["filesystem-read"] }],
      ["submit", { name: "weather", summary: "加工具" }],
      ["discard", { name: "weather", reason: "不要了" }],
    ]);
    expect(calls.every((call) => (call.context as ToolExecutionContext).sessionId === "session-1")).toBe(true);
  });

  it("accepts a 40-character title and rejects 41 before submitting to the Host", async () => {
    const { port, calls } = fakePort();
    const m = mount(port);
    const { inputSchema } = m.registered.find(item => item.definition.name === "plugin_edit_submit")!.definition;
    expect(inputSchema).toMatchObject({ properties: { summary: { description: expect.stringMatching(/标题，只写改了什么.*40/) } } });
    const submit = (summary: string) => m.call("plugin_edit_submit", materializeToolArguments(inputSchema, { name: "weather", summary }));
    const title = "改".repeat(40);
    expect(await submit(title)).toMatchObject({ status: "completed" });
    for (const summary of [title + "动", "改".repeat(39) + "🌦"]) {
      const result = await submit(summary);
      expect(result).toMatchObject({ status: "failed", failure: { code: "INVALID_INPUT" } });
      expect(result.modelOutput[0].text).toMatch(/summary.*40.*41.*标题只写改了什么/);
    }
    expect(calls.map(call => call.input)).toEqual([{ name: "weather", summary: title }]);
    await m.dispose();
  });

  it("rejects bad input of each tool before reaching the Host", async () => {
    const { port, calls } = fakePort();
    const m = mount(port);
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["harness_inspect", { plugin: "filesystem-read" }, /plugin 只能和 query/],
      ["plugin_edit_start", { name: "Weather Tool", purpose: "x" }, /修改名 "Weather Tool" 不合法/],
      ["plugin_edit_submit", { name: "weather" }, /缺少 summary/],
      ["plugin_edit_discard", { name: "weather", reason: " " }, /缺少 reason/],
    ];
    for (const [name, args, message] of cases) {
      const result = await m.call(name, args);
      expect(result.status, name).toBe("failed");
      expect(result.failure.code, name).toBe("INVALID_INPUT");
      expect(result.modelOutput[0].text, name).toMatch(message);
    }
    expect(calls).toEqual([]);
  });

  it("writes each failure with stage, plugin, file:line:column, the whole message, the judgement but no instructions; stacks last, cut at 40 lines", async () => {
    const message = `类型错误：${"很长的消息".repeat(200)}`;
    const stack = Array.from({ length: 60 }, (_, index) => `    at frame${index} (plugin.ts:${index}:1)`).join("\n");
    const result: SubmitResult = {
      application: "check-failed", nextStep: "请再提交",
      failures: [
        { stage: "check", pluginId: "custom.weather", file: "bundles/weather/plugins/forecast/plugin.ts", line: 12, column: 7, message, judgement: "参数类型不对。", check: "types", nextStep: "请再提交", stack },
        { stage: "check", file: "bundles/weather/patch.yml", message: "目标不存在。", check: "composition", nextStep: "" },
      ],
    };
    const { port } = fakePort(undefined, { submit: async () => result });
    const text: string = (await mount(port).call("plugin_edit_submit", { name: "weather", summary: "x" })).modelOutput[0].text;
    expect(text).toContain("application: check-failed");
    expect(text).toContain("阶段：check");
    expect(text).toContain("插件：custom.weather");
    expect(text).toContain("位置：bundles/weather/plugins/forecast/plugin.ts:12:7");
    expect(text).toContain(message);
    expect(text).toContain("Host 的判断：参数类型不对。");
    expect(text).toContain("检查：types");
    expect(text).toContain("位置：bundles/weather/patch.yml");
    expect(text).toContain("frame39");
    expect(text).not.toContain("frame40");
    expect(text).toContain("还有 20 行");
    expect(text.indexOf("调用栈")).toBeGreaterThan(text.indexOf("目标不存在"));
    expect(text).not.toMatch(/下一步：|请再提交/);
  });

  it("says so when the Host has no plugin editing, and returns an unexpected error with its stack", async () => {
    const none = await mount(undefined).call("harness_inspect", {});
    expect(none).toMatchObject({ status: "failed", failure: { code: "PLUGIN_EDITS_UNAVAILABLE" } });
    const { port } = fakePort(undefined, { submit: async () => { throw new Error("git 坏了"); } });
    const broken = await mount(port).call("plugin_edit_submit", { name: "weather", summary: "x" });
    expect(broken).toMatchObject({ status: "failed", failure: { code: "PLUGIN_EDIT_FAILED" } });
    expect(broken.modelOutput[0].text).toContain("git 坏了");
    expect(broken.modelOutput[0].text).toContain("调用栈");
  });

  it("copies the Host's roots into this generation, follows changes, and takes them back on dispose", async () => {
    const dir = realpathSync(await mkdtemp(join(tmpdir(), "plugin-roots-")));
    dirs.push(dir);
    const repo = join(dir, "repo");
    const worktree = join(dir, "worktrees", "weather");
    const roots = new PluginEditRoots();
    roots.addDirectory(repo);
    const { port } = fakePort(roots);
    const m = mount(port);
    expect(m.readable.has(join(repo, "harness.yml"))).toBe(true);
    roots.add(worktree, { allowDelete: true, sessionId: "session-1" });
    expect(m.writable.has(join(worktree, "a.ts"), "delete", "session-1")).toBe(true);
    expect(m.writable.has(join(worktree, "a.ts"), "write", "session-2")).toBe(false);
    // A second generation made later starts with the same list.
    const later = mount(port);
    expect(later.writable.has(join(worktree, "a.ts"), "write", "session-1")).toBe(true);
    roots.remove(worktree);
    expect(m.writable.has(join(worktree, "a.ts"), "write", "session-1")).toBe(false);
    expect(later.writable.has(join(worktree, "a.ts"), "write", "session-1")).toBe(false);
    await m.dispose();
    expect(m.readable.has(join(repo, "harness.yml"))).toBe(false);
    expect(later.readable.has(join(repo, "harness.yml"))).toBe(true);
    roots.add(worktree, {});
    expect(m.writable.has(join(worktree, "a.ts"))).toBe(false);
    await later.dispose();
  });
});

describe("submit result text", () => {
  it("folds newline whitespace in long purposes and preserves other spaces", () => {
    const result: SubmitResult = { application: "rejected", nextStep: "retry", purpose: `  keep  spaces${" ".repeat(100_000)}\n \n  next  ` };
    expect(formatSubmit("edit", result)).toContain("目的：  keep  spaces next  ");
  });
});

it("rejects replay lists longer than three before reaching the Host", () => {
  expect(() => parseSubmitInput({ name: "replay", summary: "x", replay: ["a", "b", "c", "d"] })).toThrow("最多 3 个");
  expect(parseSubmitInput({ name: "replay", summary: "x", replay: ["a", "b", "c"] }).replay).toEqual(["a", "b", "c"]);
});
