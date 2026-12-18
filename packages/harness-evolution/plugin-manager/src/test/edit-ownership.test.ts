import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  agentProfileFile, createAgentConfig, headOf, INITIAL_PROFILE, readEdit, startEdit, writeEdit,
} from "@actspace/harness-repo";
import { afterEach, expect, it, vi } from "vitest";
import { HOST_EDIT_SESSION } from "../restart.js";
import { checkoutEdit, commitFiles, copyEdit, setup } from "./edits-fixture.js";
import { cleanTempDirs } from "./fixtures.js";

afterEach(cleanTempDirs);

const owner = "agt_owner";
const other = "agt_other";
const foreign = agentProfileFile(other);

async function proposal() {
  const t = await setup();
  const { record } = await checkoutEdit(t.edits, { name: "tune", purpose: "修改当前 Agent", sessionId: "engineer-x", agentId: owner });
  const file = join(record.worktree, foreign);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, INITIAL_PROFILE);
  await writeFile(join(record.worktree, "notes.md"), "notes");
  await commitFiles(record);
  return { ...t, record };
}

it("rejects another Agent's directory on submission and names the repository path", async () => {
  const t = await proposal();
  const result = await t.edits.submit("tune", "修改", {}, { reason: "原因", evidence: [{ text: "依据" }] }, { agentId: owner, sessionId: t.record.sessionId });
  await t.edits.close();
  expect(result).toMatchObject({ application: "check-failed", failures: [
    { stage: "check", check: "agent-directory", file: foreign, message: expect.stringContaining(foreign), nextStep: "" },
  ] });
  expect(t.approvals).toHaveLength(0);
  expect(await headOf(t.repo)).toBe(t.initial);
}, 30_000);

it("rechecks the submitted branch even if main independently acquired the same foreign file", async () => {
  const t = await proposal();
  // A proposal saved by a previous version. The trial tree alone no longer shows the foreign change.
  await writeEdit(t.dataRoot, { ...t.record, status: "pending-review", submittedCommit: await headOf(t.repo, t.record.branch), pendingMain: t.initial });
  await createAgentConfig(t.dataRoot, other, "其他 Agent");
  try {
    await vi.waitFor(async () => expect(await readEdit(t.dataRoot, t.record.name)).toMatchObject({
      status: "needs-update", statusNote: expect.stringContaining(foreign),
    }), { timeout: 5000 });
  } finally { await t.edits.close(); }
}, 30_000);

it("revokes the original grant and file access when the user rejects an edit", async () => {
  const t = await setup({ approve: async () => ({ approved: false, reason: "不合适" }) });
  const record = await copyEdit(t.edits, "rejected");
  const grant = t.roots.pluginEdits(record.sessionId)[0]!;
  const file = join(realpathSync(record.worktree), "draft.md");
  expect(t.roots.has(file, "write", record.sessionId)).toBe(true);
  expect((await t.edits.submit(record.name, "修改", {})).application).toBe("rejected");
  expect(grant.revoked.aborted).toBe(true);
  expect(t.roots.pluginEdits(record.sessionId)).toEqual([]);
  expect(t.roots.has(file, "write", record.sessionId)).toBe(false);
  expect(t.roots.has(file, "delete", record.sessionId)).toBe(false);
  await t.edits.close();
}, 30_000);

it("does not register a Host settings edit when it opens alongside a Session edit", async () => {
  const t = await setup();
  await t.edits.close();
  const { record } = await startEdit(t.dataRoot, { name: "switch", purpose: "开关", sessionId: HOST_EDIT_SESSION });
  const file = join(realpathSync(record.worktree), "harness.yml");
  await startEdit(t.dataRoot, { name: "user", purpose: "普通修改", sessionId: "user" });
  const reopened = t.another({});
  await reopened.open();
  expect(t.roots.pluginEdits("user")).toHaveLength(1);
  expect(t.roots.pluginEdits(HOST_EDIT_SESSION)).toEqual([]);
  for (const id of [HOST_EDIT_SESSION, "user", undefined]) expect(t.roots.has(file, "write", id)).toBe(false);
  await reopened.close();
});
