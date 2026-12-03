import { describe, expect, it } from "vitest";
import { BLOCK_OVERHEAD, MESSAGE_OVERHEAD } from "../token-estimate";
import { describeRequestSystemPrompt, describeRequestTools } from "../context-estimate";
import { contextEntryKey, contextSummaryKeys, describeConversationEntries, describeStaticContextEntries, estimateConversationNode, renderSystemPrompt, sumContextBuckets } from "../context-entries";

describe("context entries", () => {
  it("classifies system sections, skills, model facts, tools and supplements", () => {
    const items = describeStaticContextEntries({
      sections: [
        { id: "core", owner: "actspace.context-system", order: 0, content: "  base  " },
        { id: "workspace", owner: "actspace.context-rules", order: 1, content: "rule text" },
      ],
      modelFacts: [[{ id: "pdf", name: "PDF" }], { cwd: "/w" }],
      modelFactSources: [{ owner: "actspace.context-skills", id: "core/skills-catalog" }, { owner: "actspace.runtime", id: "cwd" }],
      tools: [{ name: "read_file", pluginId: "fs" }],
      supplements: [{ owner: "paths", id: "active", text: "a" }],
    });
    const byKey = new Map(items.map(item => [item.entry.key, item.entry]));
    expect(byKey.get(contextEntryKey("section", "actspace.context-system", "core"))).toMatchObject({ bucket: "systemPrompt", estimatedTokens: 1 + BLOCK_OVERHEAD });
    expect(byKey.get(contextEntryKey("section", "actspace.context-rules", "workspace"))?.bucket).toBe("rules");
    expect(byKey.get(contextEntryKey("skill", "actspace.context-skills", "core/skills-catalog", "pdf"))).toMatchObject({ bucket: "skills", title: "PDF" });
    expect(byKey.get(contextEntryKey("model-facts"))?.bucket).toBe("systemPrompt");
    expect(byKey.get(contextEntryKey("tool", "fs", "read_file"))?.bucket).toBe("tools");
    const supplement = byKey.get(contextEntryKey("supplement", "paths", "active"))!;
    expect(supplement.bucket).toBe("systemPrompt");
    expect(supplement.estimatedTokens).toBeGreaterThan(BLOCK_OVERHEAD + MESSAGE_OVERHEAD);
  });

  it("splits assistant messages and charges the message overhead once", () => {
    const node = { kind: "assistant", messageId: "a", content: [{ type: "text", text: "abcd" }, { type: "reasoning", text: "abcd" }, { type: "tool-call", callId: "c", name: "read", arguments: "{}" }] };
    const items = describeConversationEntries([node], new Map());
    expect(items.map(item => item.entry.kind)).toEqual(["assistant", "thinking", "tool-call"]);
    const total = items.reduce((sum, item) => sum + item.entry.estimatedTokens, 0);
    expect(total).toBe((1 + BLOCK_OVERHEAD) * 2 + (1 + 1 + BLOCK_OVERHEAD) + MESSAGE_OVERHEAD);
    expect(estimateConversationNode(node)).toBe(total);
  });

  it("keys compaction summaries by compaction id", () => {
    const keys = contextSummaryKeys({ summaryIds: ["old"], summaries: [{ messageId: "m", compactionId: "c1" }] });
    const items = describeConversationEntries([{ kind: "user", messageId: "m", content: "sum" }, { kind: "user", messageId: "old", content: "x" }, { kind: "user", messageId: "u", content: "hi" }], keys);
    expect(items.map(item => [item.entry.key, item.entry.bucket])).toEqual([
      [contextEntryKey("summary", "c1"), "summarizedConversation"],
      [contextEntryKey("summary", "old"), "summarizedConversation"],
      [contextEntryKey("message", "u"), "conversation"],
    ]);
    expect(sumContextBuckets(items.map(item => item.entry)).conversation).toBe(1 + BLOCK_OVERHEAD + MESSAGE_OVERHEAD);
  });

  it("renders the system prompt with runtime facts last", () => {
    expect(renderSystemPrompt([" a ", { b: 1 }, ""], [{ c: 2 }])).toBe('a\n\n{"b":1}\n\n<runtime_facts>\n[{"c":2}]\n</runtime_facts>');
  });

  it("keeps tool provenance in panel entries without counting or displaying it as model text", () => {
    const tool = { name: "read", description: "Read", inputSchema: { type: "object" } };
    const baseline = describeStaticContextEntries({ sections: [], modelFacts: [], tools: [tool], supplements: [] })[0]!;
    const modifiedBy = [{ bundle: "read-help", mode: "append" as const }];
    const changed = { ...tool, provenance: { contextTexts: modifiedBy } };
    const item = describeStaticContextEntries({ sections: [], modelFacts: [], tools: [changed], supplements: [] })[0]!;
    expect(item.entry.modifiedBy).toEqual(modifiedBy);
    expect(item.entry.estimatedTokens).toBe(baseline.entry.estimatedTokens);
    expect(item.text).toBe(baseline.text);
    expect(describeRequestTools({ tools: [changed] })[0]?.modifiedBy).toEqual(modifiedBy);
  });

  it("keeps Skill provenance per id for catalog facts and invocation sections", () => {
    const content = [{ id: "added", name: "Added" }, { id: "plain", name: "Plain" }];
    const modifiedBy = [{ bundle: "skills", mode: "skill-add" as const }];
    const provenance = { contextTexts: modifiedBy, contextTextsBySkill: { added: modifiedBy } };
    const sections = [{ id: "core/selected-skills", owner: "actspace.context-skills", order: 0, content, provenance }];
    const entries = describeStaticContextEntries({ sections, modelFacts: [content], modelFactSources: [{ id: "core/skills-catalog", owner: "actspace.context-skills", provenance }], tools: [], supplements: [] });
    expect(entries.filter(item => item.entry.bucket === "skills").map(item => item.entry.modifiedBy)).toEqual([modifiedBy, undefined, modifiedBy, undefined]);
    expect(describeRequestSystemPrompt({ sections, modelFacts: [{ id: "core/skills-catalog", owner: "actspace.context-skills", content, provenance }] }).filter(entry => entry.bucket === "skills").map(entry => entry.modifiedBy)).toEqual([modifiedBy, undefined, modifiedBy, undefined]);
  });
});

describe("rule file entries", () => {
  const rule = { title: "Project instructions: CLAUDE.md", content: "Always run the tests." };
  const section = (extra: Record<string, unknown>) => ({ id: "host/project-instructions/CLAUDE.md", owner: "actspace.context-rules", order: 2000, content: rule, ...extra });
  const entryOf = (input: ReturnType<typeof section>) => describeStaticContextEntries({ sections: [input], modelFacts: [], tools: [], supplements: [] })[0]!;

  it("titles a rule by its file path, shows the rule text itself, and keeps the token count of what the model receives", () => {
    const withPath = entryOf(section({ provenance: { path: "/repo/CLAUDE.md" } }));
    const without = entryOf(section({}));
    expect(withPath.entry).toMatchObject({ bucket: "rules", title: "/repo/CLAUDE.md", source: "actspace.context-rules" });
    expect(withPath.text).toBe("Always run the tests.");
    expect(withPath.entry.estimatedTokens).toBe(without.entry.estimatedTokens);
    expect(withPath.entry.key).toBe(without.entry.key);
  });

  it("falls back to the section id and the raw content when there is no usable path", () => {
    const fallback = entryOf(section({}));
    expect(fallback.entry.title).toBe("host/project-instructions/CLAUDE.md");
    expect(fallback.text).toBe(JSON.stringify(rule));
    expect(entryOf(section({ provenance: { path: "" } })).entry.title).toBe("host/project-instructions/CLAUDE.md");
    expect(entryOf({ ...section({ provenance: { path: "/repo/x.md" } }), content: "plain rule" }).text).toBe("plain rule");
  });

  it("keeps the full absolute path in `path`, a file-name-preserving short title, and carries both through the request-record path", () => {
    const long = `/${"deep/".repeat(30)}CLAUDE.md`;
    const { entry } = entryOf(section({ provenance: { path: long } }));
    expect(entry.path).toBe(long);
    expect(entry.title.length).toBeLessThanOrEqual(80);
    expect(entry.title.endsWith("/CLAUDE.md")).toBe(true);
    const projected = describeRequestSystemPrompt({ sections: [section({ provenance: { path: long } })], modelFacts: [] });
    expect(projected).toEqual([expect.objectContaining({ bucket: "rules", path: long, title: entry.title })]);
    expect(entryOf(section({ provenance: { path: "/repo/CLAUDE.md" } })).entry).toMatchObject({ title: "/repo/CLAUDE.md", path: "/repo/CLAUDE.md" });
    expect(entryOf(section({})).entry.path).toBeUndefined();
  });
  it("maps a section's contextTexts provenance to modifiedBy and ignores malformed items", () => {
    const entries = describeStaticContextEntries({
      sections: [
        { id: "core/identity", owner: "actspace.context-system", order: 0, content: "base", provenance: { contextTexts: [{ bundle: "slim", mode: "replace" }, { bundle: 3, mode: "append" }, { bundle: "x", mode: "bogus" }] } },
        { id: "plain", owner: "actspace.context-system", order: 1, content: "plain", provenance: { contextTexts: [] } },
        { id: "none", owner: "actspace.context-system", order: 2, content: "none" },
      ],
      modelFacts: [], tools: [], supplements: [],
    });
    const byId = (id: string) => entries.find(item => item.entry.key === contextEntryKey("section", "actspace.context-system", id))!.entry;
    expect(byId("core/identity").modifiedBy).toEqual([{ bundle: "slim", mode: "replace" }]);
    expect(byId("plain").modifiedBy).toBeUndefined();
    expect(byId("none").modifiedBy).toBeUndefined();
  });
});
