import { expect, it, vi } from "vitest";
import { validateRunReferences } from "../composer-reference-validation";
import type { RuntimeSessionSnapshot } from "../runtime-v2";

it.each([
  ["agent", "chat", false],
  ["chat", "plan", true],
  ["chat", "agent", true],
  ["chat", undefined, false],
  ["agent", undefined, true],
] as const)("validates file references for form %s with active mode %s", async (agentForm, agentMode, allowed) => {
  const workspaceRoot = "D:/测试/我的项目";
  const file = { relativePath: "资料/新 文件.md", displayName: "新 文件.md" };
  const resolveFile = vi.fn(async () => ({ ok: true as const }));
  const result = await validateRunReferences({
    inspectSession: async () => ({ agentForm, agentMode, workspaceRoot } as RuntimeSessionSnapshot),
    resolveFile, readSessionProjection: vi.fn(),
  }, { sessionId: "s", fileReferences: [file] });
  if (allowed) {
    expect(result).toMatchObject({ ok: true, fileReferences: [file] });
    expect(resolveFile).toHaveBeenCalledWith(workspaceRoot, file.relativePath);
  } else {
    expect(result).toMatchObject({ ok: false, issue: { code: "file_references_not_allowed" } });
    expect(resolveFile).not.toHaveBeenCalled();
  }
});
