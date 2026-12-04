import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ContextTextRegistry } from "@actspace/context-texts";
import type { ContextTextBundle, ContextTextEntryDetail, ContextTextsService, ContextTextsView, ContextTextWarning } from "@actspace/shared";
import { checkContextFiles, contextReviewChanges } from "../context-review.js";
import type { RepoContent } from "../read.js";

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const defaultText = "Read {{limit}} lines";
const detail: ContextTextEntryDetail = { id: "tool/read_file/description", owner: { kind: "builtin", pluginId: "read" }, resident: true, defaultLength: defaultText.length, defaultText, defaultDigest: digest(defaultText), finalText: defaultText, variables: ["limit"], residentDelta: 0, appendedBy: [], warnings: [], contributions: [] };
export function fakeTexts(options: { used?: number; limit?: number; warnings?: ContextTextWarning[]; entries?: ContextTextEntryDetail[] } = {}): ContextTextsService {
  const entries = options.entries ?? [detail];
  const view: ContextTextsView = {
    list: prefix => entries.filter(entry => !prefix || entry.id.startsWith(prefix)), entry: id => entries.find(entry => entry.id === id), get: id => entries.find(entry => entry.id === id)!.finalText,
    snapshot: () => ({ version: 1, entries, bundles: [], resident: { used: options.used ?? 0, limit: options.limit ?? 8000 }, warnings: options.warnings ?? [] }),
  };
  return { ...view, preview: vi.fn(() => view), register: () => () => {}, registerBundles: () => () => {}, subscribe: () => () => {} };
}
async function check(path: string, text: string, options: { texts?: ContextTextsService; changed?: boolean; extra?: Record<string, string>; tools?: string[] } = {}) {
  const contents = { [path]: text, ...options.extra };
  const repo: RepoContent = { profile: { bundles: ["test"], overrides: [] }, disabledBundles: [], bundles: new Map([["test", { package: { name: "test", version: "1", type: "module", description: "test" }, patch: [], files: Object.keys(contents), plugins: new Map(options.tools ? [["new", { dir: "new", entry: "plugin.ts", files: ["plugin.ts"], manifest: { id: "new", title: "new", description: "new", host: { required: [], optional: [] }, injects: [], contributions: { tools: options.tools, events: [], services: [] } } }]] : []) }]]) };
  return checkContextFiles({ repo, source: { list: async () => Object.keys(contents), read: async file => contents[file.replace("bundles/test/", "")]! }, texts: options.texts ?? fakeTexts(), changedPaths: options.changed === false ? ["bundles/test/package.json"] : [...Object.keys(contents).map(file => `bundles/test/${file}`), ...(options.tools ? ["bundles/test/plugins/new/plugin.ts"] : [])] });
}
const append = (text: string) => `---\nmode: append\n---\n${text}`;
const replace = (text: string, base = detail.defaultDigest) => `---\nmode: replace\nbase: ${base}\n---\n${text}`;

describe("context submit validation", () => {
  it("unknown path includes nearby ids and a correction", async () => {
    const result = await check("context/tool/read_file/descriptio.md", append("x"));
    expect(result.failures[0]).toMatchObject({ file: expect.stringContaining("descriptio.md"), nextStep: expect.stringContaining("tool/read_file/description") });
  });
  it("rejects project rules explicitly", async () => {
    expect((await check("context/system/host/workspace-instructions.md", append("x"))).failures[0]?.message).toContain("项目规则");
  });
  it("rejects unknown mode and explains permitted values", async () => {
    expect((await check("context/tool/read_file/description.md", "---\nmode: merge\n---\nx")).failures[0]?.nextStep).toContain("append 或 replace");
  });
  it("rejects replacing a whole system prompt", async () => {
    expect((await check("context/system.md", replace("x"))).failures[0]?.message).toContain("只能 append");
  });
  it("requires current base with default text and digest", async () => {
    const result = await check("context/tool/read_file/description.md", replace("x", "000000000000"));
    expect(result.failures[0]?.message).toContain(detail.defaultDigest);
    expect(result.failures[0]?.message).toContain(defaultText);
  });
  it("rejects missing base", async () => {
    expect((await check("context/tool/read_file/description.md", "---\nmode: replace\n---\nx")).failures[0]?.message).toContain("base");
  });
  it("retains stale unchanged replacements as warnings", async () => {
    const texts = fakeTexts({ warnings: [{ code: "stale-base", bundle: "test", message: "old base" }] });
    const result = await check("context/tool/read_file/description.md", replace("short", "000000000000"), { changed: false, texts });
    expect(result.failures).toEqual([]);
    expect(result.warnings[0]?.code).toBe("stale-base");
  });
  it("rejects competing replacements using the preview's conflict", async () => {
    const texts = fakeTexts({ warnings: [{ code: "replace-conflict", bundle: "test", path: "context/tool/read_file/description.md", entryId: detail.id, message: "other already replaces it" }], entries: [{ ...detail, contributions: [
      { bundle: "other", mode: "replace", path: "context/tool/read_file/description.md", text: "x", active: true },
      { bundle: "test", mode: "replace", path: "context/tool/read_file/description.md", text: "y", active: false },
    ] }] });
    expect((await check("context/tool/read_file/description.md", replace("x"), { texts })).failures[0]?.nextStep).toContain("改已经覆盖它的包里的文件（other）");
  });
  it("rejects empty tool descriptions", async () => {
    expect((await check("context/tool/read_file/description.md", replace("  \n"))).failures[0]?.message).toContain("不能为空");
  });
  it("rejects unknown variables and lists allowed ones", async () => {
    expect((await check("context/tool/read_file/description.md", append("{{offset}}"))).failures[0]?.nextStep).toContain("limit");
  });
  it("resident failure has three numbers and both remedies", async () => {
    const texts = fakeTexts();
    const next = fakeTexts({ used: 8001 });
    texts.preview = vi.fn(() => next);
    const result = await check("context/tool/read_file/description.md", append("x"), { texts });
    expect(result.failures[0]).toMatchObject({ message: expect.stringContaining("现在已用 0 字符，上限 8000 字符，这次要增加 8001 字符"), nextStep: expect.stringContaining("Skill") });
    expect(result.failures[0]?.nextStep).toContain("改短");
  });
  it("describes negative resident usage as a net reduction while preserving the signed calculation", async () => {
    const texts = fakeTexts({ used: -244 });
    texts.preview = vi.fn(() => fakeTexts({ used: 8001 }));
    const result = await check("context/tool/read_file/description.md", append("x"), { texts });
    expect(result.failures[0]?.message).toContain("当前启用的包让常驻文本净减少 244 字符，上限 8000 字符，这次要增加 8245 字符");
    expect(result.failures[0]?.message).not.toContain("已用 -");
  });
  it("lets a bundle edit its own added Skill without asking for an invented default digest", async () => {
    const texts = new ContextTextRegistry();
    const path = "context/skills/review/SKILL.md";
    texts.registerBundles([{ name: "test", order: 0, files: [], skills: [{ entryId: "skills/review", path, text: "---\nname: review\ndescription: Old\n---\nbody", description: "Old" }] }]);
    const result = await check(path, "---\nname: review\ndescription: Review\n---\nnew body", { texts });
    expect(result.failures).toEqual([]);
    expect(result.view.entry("skills/review")).toMatchObject({ owner: { kind: "bundle", bundle: "test" }, contributions: [{ mode: "skill-add" }] });
    expect(result.view.entry("skills/review")).not.toHaveProperty("defaultDigest");
  });
  it("rejects malformed Skills", async () => {
    expect((await check("context/skills/review/SKILL.md", "---\nname: review\n---\nbody")).failures[0]?.message).toContain("description");
  });
  it("requires full default Skill digest on replacement", async () => {
    const texts = fakeTexts({ entries: [{ ...detail, id: "skills/review" }] });
    const result = await check("context/skills/review/SKILL.md", "---\nname: review\ndescription: Review\n---\nbody", { texts });
    expect(result.failures[0]?.message).toContain(detail.defaultDigest);
  });
  it("rejects disabled tools and tells how to enable", async () => {
    expect((await check("context/tool/disabled/description.md", append("x"))).failures[0]?.nextStep).toContain("先启用目标工具");
  });
  it("new tools allow append including deferred params/variables", async () => {
    const result = await check("context/tool/new/params/x.md", append("{{x}}"), { tools: ["new"] });
    expect(result.failures).toEqual([]);
  });
  it("new tools reject replace", async () => {
    expect((await check("context/tool/new/description.md", replace("x"), { tools: ["new"] })).failures[0]?.message).toContain("只能追加");
  });
  it("missing variable is a preview warning, not a failure", async () => {
    const result = await check("context/tool/read_file/description.md", replace("short"), { texts: fakeTexts({ warnings: [{ code: "missing-variable", message: "limit omitted" }] }) });
    expect(result.failures).toEqual([]); expect(result.warnings[0]?.code).toBe("missing-variable");
  });
  it("absent global rules can append but cannot replace", async () => {
    const texts = fakeTexts({ entries: [{ ...detail, id: "system/host/user-instructions", owner: { kind: "user-file", path: "/home/AGENTS.md", exists: false } }] });
    expect((await check("context/system/host/user-instructions.md", replace("x"), { texts })).failures[0]?.message).toContain("不存在");
  });
  it("system sections can be replaced with empty text", async () => {
    const texts = fakeTexts({ entries: [{ ...detail, id: "system/core/safety" }] });
    expect((await check("context/system/core/safety.md", replace(""), { texts })).failures).toEqual([]);
  });
  it("review uses preview final text and resident delta rather than merging again", () => {
    const before = fakeTexts();
    const after = fakeTexts({ entries: [{ ...detail, finalText: "final supplied by registry", residentDelta: -12, contributions: [{ mode: "replace", bundle: "test", path: "context/tool/read_file/description.md", text: "x", active: true }] }] });
    expect(contextReviewChanges(before, after, ["bundles/test/context/tool/read_file/description.md"])[0]).toMatchObject({ mode: "replace", finalText: "final supplied by registry", residentDelta: -12, diff: expect.stringContaining("+final supplied by registry") });
  });
});

describe("context review contribution ownership", () => {
  const path = "context/tool/read_file/description.md";
  const bundle = (name: string, text: string, order = 0): ContextTextBundle => ({ name, order, files: [{ entryId: detail.id, path, mode: "append", text }] });
  function views(before: ContextTextBundle[], after: ContextTextBundle[]) {
    const texts = new ContextTextRegistry();
    texts.register({ id: detail.id, owner: detail.owner, resident: true, variables: detail.variables, text: defaultText });
    return [texts.preview(before), texts.preview(after)] as const;
  }

  it.each([false, true])("omits unused text files even with another private contribution: %s", privateText => {
    const enabled = privateText ? [bundle("agent-context", "Private guidance")] : [];
    const [before, after] = views(enabled, enabled);
    expect(contextReviewChanges(before, after, [`bundles/unused/${path}`])).toEqual([]);
  });

  it("omits unused Skill files and assets with no registered contribution", () => {
    const [before, after] = views([], []);
    expect(contextReviewChanges(before, after, ["bundles/unused/context/skills/review/SKILL.md", "bundles/unused/context/skills/review/reference.md"])).toEqual([]);
  });

  it("retains a real contribution whose final text and resident delta are unchanged", () => {
    const unchanged: ContextTextBundle = { name: "test", order: 0, files: [{ entryId: detail.id, path, mode: "replace", base: detail.defaultDigest, text: defaultText }] };
    const [before, after] = views([], [unchanged]);
    expect(contextReviewChanges(before, after, [`bundles/test/${path}`])).toMatchObject([
      { entryId: detail.id, mode: "replace", diff: "", residentDelta: 0 },
    ]);
  });

  it("keeps a real private deletion when a shared contribution remains", () => {
    const shared = bundle("shared", "Shared guidance");
    const own = bundle("agent-context", "Private guidance", 1);
    const [before, after] = views([shared, own], [shared]);
    expect(contextReviewChanges(before, after, [`bundles/agent-context/${path}`])).toMatchObject([
      { entryId: detail.id, mode: "delete", residentDelta: -own.files[0]!.text.length, finalText: `${defaultText}\n\nShared guidance` },
    ]);
  });

  it("does not borrow a mode from a different file of a touched bundle", () => {
    const shared = bundle("shared", "Shared guidance");
    const own = bundle("agent-context", "Private guidance", 1);
    const [before, after] = views([shared, own], [shared]);
    expect(contextReviewChanges(before, after, [`bundles/agent-context/${path}`, "bundles/shared/context/prompt/session-title.md"])).toMatchObject([
      { entryId: detail.id, mode: "delete" },
    ]);
  });

  it.each(["enable", "disable"] as const)("reviews texts when the profile alone changes to %s a bundle", action => {
    const shared = bundle("shared", "Shared guidance");
    const own = bundle("agent-context", "Private guidance", 1);
    const [before, after] = views(action === "enable" ? [own] : [shared, own], action === "enable" ? [shared, own] : [own]);
    expect(contextReviewChanges(before, after, ["harness.yml"])).toMatchObject([
      { entryId: detail.id, mode: action === "enable" ? "append" : "delete", residentDelta: (action === "enable" ? 1 : -1) * shared.files[0]!.text.length },
    ]);
  });

  it("reviews a profile reorder that changes the final text", () => {
    const [before, after] = views([bundle("a", "A"), bundle("b", "B", 1)], [bundle("b", "B"), bundle("a", "A", 1)]);
    expect(contextReviewChanges(before, after, ["harness.yml"])).toMatchObject([
      { entryId: detail.id, mode: "append", residentDelta: 0, finalText: `${defaultText}\n\nB\n\nA` },
    ]);
  });

  it("does not report unchanged contributions for unrelated profile settings", () => {
    const enabled = [bundle("shared", "Shared guidance"), bundle("agent-context", "Private guidance", 1)];
    const [before, after] = views(enabled, enabled);
    expect(contextReviewChanges(before, after, ["harness.yml"])).toEqual([]);
  });
});
