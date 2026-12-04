import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startEdit } from "../edits.js";
import { runGit } from "../git.js";
import { discardEdit, history, mergeEdit } from "../merge.js";
import { ensureRepo } from "../repo.js";
import { commitWorktree } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

async function write(root: string, path: string, content: string) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

const INPUT = { kind: "修改", bundle: "agent-context", summary: "改自己的文本", changes: ["追加文本 system"], verification: ["检查通过"] } as const;

describe("per-Agent history kinds", () => {
  it.each(["merged", "archived"])("classifies %s own context changes and leaves profile-only edits without kinds", async (outcome) => {
    const dataRoot = await tempDir("agent-history-");
    const agentId = "agt_history";
    const start = async (name: string) => (await startEdit(dataRoot, { name, purpose: name, sessionId: "s", agentId })).record;
    const textEdit = await start("own-context");
    await write(textEdit.worktree, `agents/${agentId}/context/system.md`, "---\nmode: append\n---\nRead carefully\n");
    await commitWorktree(textEdit, "own context");
    if (outcome === "merged") {
      const result = await mergeEdit(dataRoot, textEdit, INPUT);
      expect(result.status).toBe("merged");
      expect((await history(dataRoot)).commits[0]?.kinds).toEqual(["context"]);
    } else {
      await discardEdit(dataRoot, textEdit, "不要了");
      expect((await history(dataRoot)).archived[0]?.kinds).toEqual(["context"]);
    }
    const profileEdit = await start("profile-only");
    await write(profileEdit.worktree, `agents/${agentId}/harness.yml`, "bundles: []\noverrides: []\n");
    await commitWorktree(profileEdit, "profile only");
    expect((await mergeEdit(dataRoot, profileEdit, INPUT)).status).toBe("merged");
    expect((await history(dataRoot)).commits[0]?.kinds).toEqual([]);
  });

  it("classifies legacy commits without an Agent trailer and context deletion from changed paths", async () => {
    const dataRoot = await tempDir("agent-history-legacy-");
    // Exercise the repository directly: old automatic guidance commits have no formatted Agent trailer.
    const { repo } = await ensureRepo(dataRoot);
    const path = "agents/agt_legacy/context/system.md";
    await write(repo, path, "legacy guidance\n");
    await runGit(repo, ["add", "--", path]);
    await runGit(repo, ["commit", "-m", "legacy guidance"]);
    expect((await history(dataRoot)).commits[0]?.kinds).toEqual(["context"]);
    await runGit(repo, ["rm", "--", path]);
    await runGit(repo, ["commit", "-m", "remove guidance"]);
    expect((await history(dataRoot)).commits[0]?.kinds).toEqual(["context"]);
  });
});
