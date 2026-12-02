import { describe, expect, it } from "vitest";
import { parseCliArgs, usage } from "../args";

describe("parseCliArgs", () => {
  it("parses run options", () => {
    const parsed = parseCliArgs([
      "run",
      "--input",
      "hello",
      "--workspace",
      "/tmp/work",
      "--permission-mode",
      "full-access",
      "--json",
      "--data-dir",
      "/tmp/data",
      "--out",
      "/tmp/out",
      "--mock",
    ]);

    expect(parsed.command).toBe("run");
    expect(parsed.options).toMatchObject({
      input: "hello",
      workspace: "/tmp/work",
      permissionMode: "full-access",
      permissionModeExplicit: true,
      outputFormat: "json",
      out: "/tmp/out",
      dataDir: "/tmp/data",
      mock: true,
    });
  });

  it("rejects invalid permission mode", () => {
    expect(() => parseCliArgs(["run", "--permission-mode", "wild"])).toThrow(/Invalid permission mode/);
    expect(() => parseCliArgs(["run", "--permission-mode", "trusted"])).toThrow(/Invalid permission mode/);
    expect(() => parseCliArgs(["run", "--permission-mode", "yolo"])).toThrow(/Invalid permission mode/);
  });

  it("keeps JSON and JSONL mutually exclusive", () => {
    expect(() => parseCliArgs(["run", "--json", "--jsonl"])).toThrow(/only one/);
  });

  it("supports a standalone version command", () => {
    expect(parseCliArgs(["--version"])).toEqual({ command: "version" });
  });

  it("parses persistent and resume v2 run controls", () => {
    expect(parseCliArgs(["run", "--input", "next", "--persist"])).toMatchObject({ command: "run", options: { persist: true } });
    expect(parseCliArgs(["run", "--input", "next", "--resume", "session-1"])).toMatchObject({ command: "run", options: { persist: true, resume: "session-1" } });
    expect(() => parseCliArgs(["run", "--resume"])).toThrow("Missing value");
    expect(parseCliArgs(["run", "--input", "x", "--sandbox-inherited"])).toMatchObject({ command: "run", options: { sandboxInherited: true } });
    expect((parseCliArgs(["run", "--input", "x"]) as { options: { sandboxInherited?: boolean } }).options.sandboxInherited).toBeUndefined();
  });

  it("documents optional workspace and valid stdin piping", () => {
    expect(usage()).toContain("[--workspace <path>]");
    expect(usage()).toContain("<task> | actspace-agent run");
    expect(usage()).not.toContain("<task actspace-agent");
  });

  it("requires a pinned selection and an outer sandbox for foreign artifacts", () => {
    const args = ["run", "--input", "x", "--foreign-artifacts", "/artifacts"];
    expect(() => parseCliArgs(args)).toThrow(/--harness/);
    expect(() => parseCliArgs([...args, "--harness", "/selection.json"])).toThrow(/--sandbox-inherited/);
    expect(parseCliArgs([...args, "--harness", "/selection.json", "--sandbox-inherited"])).toMatchObject({ options: { foreignArtifacts: "/artifacts" } });
    expect(usage()).toContain("--foreign-artifacts");
  });
});

it("自动审批仅允许在继承外层沙箱时开启", () => {
  expect(() => parseCliArgs(["run", "--approve-all"])).toThrow("requires --sandbox-inherited");
  expect(parseCliArgs(["run", "--approve-all", "--sandbox-inherited"])).toMatchObject({ options: { approveAll: true, sandboxInherited: true } });
});
