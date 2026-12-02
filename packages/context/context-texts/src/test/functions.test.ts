import { describe, expect, it } from "vitest";
import { contextEntryIdToFilePath, contextFilePathToEntryId, contextTextDigest, isContextTextId, parseContextTextFile } from "../files.js";
import { checkContextTemplateVariables, contextTemplateVariables, renderContextTemplate } from "../templates.js";

describe("context file parsing", () => {
  it("preserves body bytes, including CRLF, whitespace, and later Markdown frontmatter", () => {
    const body = "\r\n  Preserve {{name}}.  \r\n---\r\ntext\r\n";
    expect(parseContextTextFile(`---\r\nmode: append\r\n---\r\n${body}`)).toEqual({ mode: "append", text: body });
    expect(parseContextTextFile("---\nmode: replace\nbase: 3f9a1c2b7d10\n---\n")).toEqual({ mode: "replace", base: "3f9a1c2b7d10", text: "" });
  });

  it("preserves all-digit and leading-zero base digests", () => {
    expect(parseContextTextFile("---\nmode: replace\nbase: 000000000001\n---\nnew").base).toBe("000000000001");
    expect(parseContextTextFile('---\nmode: "replace"\nbase: "123456789012"\n---\nnew').base).toBe("123456789012");
  });

  it.each([
    ["No header", /frontmatter/],
    ["---\nbase: abcdef123456\n---\nbody", /mode/],
    ["---\nmode: remove\n---\nbody", /mode/],
    ["---\nmode: replace\n---\nbody", /requires base/],
    ["---\nmode: replace\nbase: short\n---\nbody", /12 lowercase/],
    ["---\nmode: append\nmode: replace\n---\nbody", /Invalid context frontmatter/],
    ["---\nmode: [append]\n---\nbody", /mode/],
    ["---\nmode: append\nother: ignored\n---\nbody", /Unknown.*other/],
  ])("rejects malformed or ambiguous metadata: %s", (source, error) => {
    expect(() => parseContextTextFile(source)).toThrow(error);
  });
});

describe("entry ids and bundle-relative paths", () => {
  it.each([
    ["system/core/safety", "context/system/core/safety.md"],
    ["tool/read_file/description", "context/tool/read_file/description.md"],
    ["tool/present/params/files.path", "context/tool/present/params/files.path.md"],
    ["prompt/session-title", "context/prompt/session-title.md"],
    ["message/tool-output/truncated", "context/message/tool-output/truncated.md"],
    ["skills/review-pr", "context/skills/review-pr/SKILL.md"],
    ["system/bundle/read-better", "context/system.md"],
  ])("round trips %s", (id, path) => {
    expect(contextEntryIdToFilePath(id, "read-better")).toBe(path);
    expect(contextFilePathToEntryId(path, "read-better")).toBe(id);
  });

  it.each([
    "context/../prompt/title.md", "/context/prompt/title.md", "context//prompt/title.md",
    "context\\prompt\\title.md", "context/skills/review-pr/helper.md", "context/skills/review-pr.md",
    "context/tool/read_file.md", "context/system/bundle/other.md", "context/prompt/title.txt",
  ])("rejects traversal, assets and unrecognized entry paths: %s", path => {
    expect(() => contextFilePathToEntryId(path, "read-better")).toThrow();
  });

  it("requires the owning bundle for its own system section", () => {
    expect(() => contextFilePathToEntryId("context/system.md")).toThrow(/bundle name/);
    expect(() => contextEntryIdToFilePath("system/bundle/other", "read-better")).toThrow(/another bundle/);
    expect(() => contextFilePathToEntryId("context/system.md", "../bad")).toThrow();
    expect(isContextTextId("prompt/../x")).toBe(false);
    expect(isContextTextId("data/facts")).toBe(false);
  });
});

describe("text digests and templates", () => {
  it("hashes the original text, including Skill metadata and line endings", () => {
    expect(contextTextDigest("hello")).toBe("2cf24dba5fb0");
    expect(contextTextDigest("x\n")).not.toBe(contextTextDigest("x\r\n"));
    expect(contextTextDigest("---\ndescription: old\n---\nbody")).not.toBe(contextTextDigest("---\ndescription: new\n---\nbody"));
  });

  it("reports undeclared and omitted variables separately, in stable order", () => {
    const template = '{{count}} {{name}} {{count}} {{unknown}} {"json": true}';
    expect(contextTemplateVariables(template)).toEqual(["count", "name", "unknown"]);
    expect(checkContextTemplateVariables(template, ["name", "count", "missing", "missing"])).toEqual({ used: ["count", "name", "unknown"], unknown: ["unknown"], missing: ["missing"] });
  });

  it("renders runtime values once without interpreting their braces or replacement syntax", () => {
    expect(renderContextTemplate("{{path}} | {{count}} | {{flag}} | {{path}}", { path: "$& {{count}}\n/path", count: 0, flag: false })).toBe("$& {{count}}\n/path | 0 | false | $& {{count}}\n/path");
    expect(renderContextTemplate('literal {"x": 1} ${shell} <task>')).toBe('literal {"x": 1} ${shell} <task>');
  });

  it("throws for missing runtime variables and never reads the prototype", () => {
    expect(() => renderContextTemplate("{{count}}", {})).toThrow(/Missing.*count/);
    expect(() => renderContextTemplate("{{toString}}", {})).toThrow(/Missing.*toString/);
  });
});
