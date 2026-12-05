import { readFile, writeFile } from "node:fs/promises";
import { homePath, type SpaceRecord } from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { fixture } from "./helpers.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const sessionsOf = (space: SpaceRecord) => [space.coordinator.sessionId, ...space.members.map((m) => m.sessionId)];
const spaceFile = (f: Fixture, id: string) => homePath(f.root, "spaces", id, "space.json");
const readRecord = async (f: Fixture, id: string) => JSON.parse(await readFile(spaceFile(f, id), "utf8")) as Record<string, unknown>;
/** Rewrites space.json the way a pre-feature Host left it: no `memberPermission`. */
async function stripField(f: Fixture, id: string) {
  const record = await readRecord(f, id);
  delete record.memberPermission;
  await writeFile(spaceFile(f, id), `${JSON.stringify(record, null, 2)}\n`);
}

describe("Space member permission", () => {
  it("creates the Space as auto-review and switches the coordinator and every member session", async () => {
    const f = await fixture(),
      space = f.detail.space;
    expect(space.memberPermission).toBe("auto-review");
    expect((await readRecord(f, space.id)).memberPermission).toBe("auto-review");
    expect(sessionsOf(space)).toHaveLength(2);
    for (const id of sessionsOf(space)) expect(f.runtime.setPermissionMode).toHaveBeenCalledWith(id, "auto-review");
    expect(sessionsOf(space).map((id) => f.modes.get(id))).toEqual(["auto-review", "auto-review"]);
  });

  it("applies the Space's current permission to a member added later, global or local", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await f.service.update(id, { memberPermission: "full-access" });
    const local = await f.service.addMember(id, { addedBy: "coordinator", create: { name: "Tester", guidance: "Test" } });
    expect(f.modes.get(local.member.sessionId)).toBe("full-access");
    await f.service.update(id, { memberPermission: "default" });
    const other = await f.roster.create({ name: "Writer", model: { model: "openai:gpt-test" as never, thinking: "high" } });
    const global = await f.service.addMember(id, { addedBy: "user", agentId: other.id });
    expect(f.modes.get(global.member.sessionId)).toBe("default");
  });

  it("retires the new session and rolls the add back when the switch fails", async () => {
    const f = await fixture(),
      id = f.detail.space.id,
      before = await f.roster.list({ scope: "all" });
    vi.mocked(f.runtime.setPermissionMode).mockRejectedValueOnce(new Error("switch failed"));
    await expect(f.service.addMember(id, { addedBy: "coordinator", create: { name: "Failed", guidance: "x" } })).rejects.toThrow("switch failed");
    expect(await f.roster.list({ scope: "all" })).toEqual(before);
    expect((await f.service.get(id))?.members).toHaveLength(1);
    const created = vi.mocked(f.runtime.create).mock.results.at(-1)!;
    const sessionId = await created.value;
    expect(f.holds.has(sessionId)).toBe(true);
    expect(f.archived.has(sessionId)).toBe(true);
  });

  it("fails create as a whole and retires the coordinator when the first switch fails", async () => {
    const f = await fixture();
    vi.mocked(f.runtime.setPermissionMode).mockRejectedValueOnce(new Error("switch failed"));
    await expect(f.service.create({ name: "Broken", memberAgentIds: [f.agent.id] })).rejects.toThrow("switch failed");
    const coordinator = await vi.mocked(f.runtime.create).mock.results.at(-1)!.value;
    expect(f.archived.has(coordinator)).toBe(true);
    expect(await f.service.list()).toHaveLength(1);
  });

  it("update({ memberPermission }) saves the field and switches every session, including ones changed by hand", async () => {
    const f = await fixture(),
      space = f.detail.space,
      ids = sessionsOf(space);
    f.modes.set(ids[1], "full-access");
    const saved = await f.service.update(space.id, { memberPermission: "default", name: "Renamed" });
    expect(saved).toMatchObject({ memberPermission: "default", name: "Renamed" });
    expect((await readRecord(f, space.id)).memberPermission).toBe("default");
    expect(ids.map((id) => f.modes.get(id))).toEqual(["default", "default"]);
    expect((await f.service.get(space.id))?.space.memberPermission).toBe("default");
  });

  it("an update without memberPermission does not touch any session", async () => {
    const f = await fixture(),
      calls = vi.mocked(f.runtime.setPermissionMode).mock.calls.length;
    await f.service.update(f.detail.space.id, { name: "Only name" });
    expect(vi.mocked(f.runtime.setPermissionMode).mock.calls).toHaveLength(calls);
  });

  it("rejects an unknown permission value without saving", async () => {
    const f = await fixture();
    await expect(f.service.update(f.detail.space.id, { memberPermission: "yolo" as never })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect((await readRecord(f, f.detail.space.id)).memberPermission).toBe("auto-review");
  });

  it("one session that cannot switch is logged and skipped; the others switch and the save still succeeds", async () => {
    const f = await fixture(),
      space = f.detail.space,
      [coordinator, worker] = sessionsOf(space);
    f.failPermission.add(coordinator);
    await expect(f.service.update(space.id, { memberPermission: "full-access" })).resolves.toMatchObject({ memberPermission: "full-access" });
    expect((await readRecord(f, space.id)).memberPermission).toBe("full-access");
    expect(f.modes.get(worker)).toBe("full-access");
    expect(f.modes.get(coordinator)).toBe("auto-review");
    expect(f.errors).toHaveLength(1);
  });

  it("refuses to change the permission of an archived Space", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await f.service.archive(id);
    await expect(f.service.update(id, { memberPermission: "default" })).rejects.toMatchObject({ code: "ARCHIVED" });
  });

  describe("upgrading a Space that has no memberPermission", () => {
    it("switches every session once, writes the field, and does not switch again on the next start", async () => {
      const f = await fixture(),
        id = f.detail.space.id,
        ids = sessionsOf(f.detail.space);
      await f.service.dispose();
      await stripField(f, id);
      for (const session of ids) f.modes.set(session, "default");
      vi.mocked(f.runtime.setPermissionMode).mockClear();
      const next = await f.reopen();
      // Loading the file must not invent the marker's value.
      expect((await next.get(id))?.space.memberPermission).toBeUndefined();
      await next.start();
      expect(vi.mocked(f.runtime.setPermissionMode).mock.calls.map((c) => c[0]).sort()).toEqual([...ids].sort());
      expect(ids.map((s) => f.modes.get(s))).toEqual(["auto-review", "auto-review"]);
      expect((await readRecord(f, id)).memberPermission).toBe("auto-review");
      expect((await next.get(id))?.space.memberPermission).toBe("auto-review");
      vi.mocked(f.runtime.setPermissionMode).mockClear();
      const again = await f.reopen();
      await again.start();
      expect(f.runtime.setPermissionMode).not.toHaveBeenCalled();
    });

    it("does not write the field when any session fails, and tries again on the next start", async () => {
      const f = await fixture(),
        id = f.detail.space.id,
        ids = sessionsOf(f.detail.space);
      await f.service.dispose();
      await stripField(f, id);
      for (const session of ids) f.modes.set(session, "default");
      f.failPermission.add(ids[1]);
      const next = await f.reopen();
      await next.start();
      expect(f.modes.get(ids[0])).toBe("auto-review");
      expect(f.modes.get(ids[1])).toBe("default");
      expect(await readRecord(f, id)).not.toHaveProperty("memberPermission");
      expect(f.errors.length).toBeGreaterThan(0);
      f.failPermission.clear();
      const again = await f.reopen();
      await again.start();
      expect(ids.map((s) => f.modes.get(s))).toEqual(["auto-review", "auto-review"]);
      expect((await readRecord(f, id)).memberPermission).toBe("auto-review");
    });

    it("leaves a Host that cannot switch any session able to start; the Space still loads", async () => {
      const f = await fixture(),
        id = f.detail.space.id;
      await f.service.dispose();
      await stripField(f, id);
      for (const session of sessionsOf(f.detail.space)) f.failPermission.add(session);
      const next = await f.reopen();
      await expect(next.start()).resolves.toBeUndefined();
      expect((await next.get(id))?.space.name).toBe("Build");
    });

    it("skips an archived Space on start and upgrades it when it is restored", async () => {
      const f = await fixture(),
        id = f.detail.space.id,
        ids = sessionsOf(f.detail.space);
      await f.service.archive(id);
      await f.service.dispose();
      await stripField(f, id);
      for (const session of ids) f.modes.set(session, "default");
      vi.mocked(f.runtime.setPermissionMode).mockClear();
      const next = await f.reopen();
      await next.start();
      expect(f.runtime.setPermissionMode).not.toHaveBeenCalled();
      expect(await readRecord(f, id)).not.toHaveProperty("memberPermission");
      await next.restore(id);
      expect(ids.map((s) => f.modes.get(s))).toEqual(["auto-review", "auto-review"]);
      expect((await readRecord(f, id)).memberPermission).toBe("auto-review");
    });

    it("restoring an archived Space that already has the field does not switch sessions", async () => {
      const f = await fixture(),
        id = f.detail.space.id;
      await f.service.update(id, { memberPermission: "full-access" });
      await f.service.archive(id);
      vi.mocked(f.runtime.setPermissionMode).mockClear();
      await f.service.restore(id);
      expect(f.runtime.setPermissionMode).not.toHaveBeenCalled();
      expect((await f.service.get(id))?.space.memberPermission).toBe("full-access");
    });
  });
});
