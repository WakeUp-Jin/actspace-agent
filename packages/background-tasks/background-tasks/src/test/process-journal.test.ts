import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProcessJournal } from "../process-journal.js";

it("only signals the still-owned detached group and forgets completed and unprovable jobs", async () => {
  const root = await mkdtemp(join(tmpdir(), "process-journal-"));
  const killed: number[] = [];
  try {
    const first = new ProcessJournal(root, () => 200);
    await expect(new ProcessJournal(root, () => undefined).record("a", "no-birth", 105)).rejects.toThrow("命令未执行");
    await first.record("a","background",101);
    await first.record("a","reused",102);
    await first.record("b","unknown",103);
    const complete = await first.record("a","completed",104);
    await complete();
    const next = new ProcessJournal(root, pid => pid === 103 ? undefined : pid === 102 ? 500 : 200, group => killed.push(group));
    await next.recover();
    await next.recover();
    expect(killed).toEqual([101]);
  } finally { await rm(root,{recursive:true,force:true}); }
});
