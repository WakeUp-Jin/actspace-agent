import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";

describe("Space session read-only admission", () => {
  it.each([false, true])("restores idle sessions without mail to wake them (restart: %s)", async (restart) => {
    const f = await fixture();
    const { id, coordinator, members } = f.detail.space;
    await f.service.archive(id);
    const service = restart ? await f.reopen() : f.service;
    const restored: string[] = [];
    const stop = service.observe(id, (event) => {
      if (event.type === "member-status" && event.state.status === "idle") restored.push(event.sessionId);
    });
    await service.restore(id);
    stop();
    expect(await service.get(id)).toMatchObject({
      space: { state: "active" },
      coordinator: { status: "idle" },
      members: [{ status: "idle" }],
    });
    expect(restored.sort()).toEqual([coordinator.sessionId, members[0].sessionId].sort());
  });
  it("admits an active Space's coordinator and member sessions, judged by the current record", async () => {
    const f = await fixture(),
      s = f.detail.space;
    await expect(f.service.admission(s.coordinator.sessionId, { spaceId: s.id, role: "coordinator" })).resolves.toEqual({ ok: true });
    await expect(f.service.admission(s.members[0].sessionId, { spaceId: s.id, role: "worker" })).resolves.toEqual({ ok: true });
  });
  it("refuses every session of an archived Space with the reason, and admits again after restore", async () => {
    const f = await fixture(),
      s = f.detail.space;
    await f.service.archive(s.id);
    for (const [sessionId, role] of [[s.coordinator.sessionId, "coordinator"], [s.members[0].sessionId, "worker"]] as const) {
      const result = await f.service.admission(sessionId, { spaceId: s.id, role });
      expect(result).toMatchObject({ ok: false, code: "SPACE_ARCHIVED" });
      expect(result.ok ? "" : result.message).toContain("已归档");
    }
    await f.service.restore(s.id);
    await expect(f.service.admission(s.members[0].sessionId, { spaceId: s.id, role: "worker" })).resolves.toEqual({ ok: true });
  });
  it("refuses a removed member's session and a deleted Space's sessions", async () => {
    const f = await fixture(),
      s = f.detail.space,
      memberSession = s.members[0].sessionId;
    await f.service.removeMember(s.id, f.agent.id);
    expect(await f.service.admission(memberSession, { spaceId: s.id, role: "worker" })).toMatchObject({ ok: false, code: "SPACE_NOT_MEMBER" });
    await f.service.delete(s.id);
    const gone = await f.service.admission(s.coordinator.sessionId, { spaceId: s.id, role: "coordinator" });
    expect(gone).toMatchObject({ ok: false, code: "SPACE_GONE" });
  });
  it("refuses a session that claims to be this Space's coordinator or member but is not in its record", async () => {
    const f = await fixture(),
      s = f.detail.space;
    expect(await f.service.admission("stray", { spaceId: s.id, role: "coordinator" })).toMatchObject({ ok: false, code: "SPACE_NOT_MEMBER" });
    expect(await f.service.admission(s.coordinator.sessionId, { spaceId: s.id, role: "worker" })).toMatchObject({ ok: false, code: "SPACE_NOT_MEMBER" });
  });
  it("refuses a Worker whose global Agent was deleted, even before the member record is cleaned up", async () => {
    const f = await fixture(),
      s = f.detail.space;
    await f.roster.delete(f.agent.id);
    expect(await f.service.admission(s.members[0].sessionId, { spaceId: s.id, role: "worker" })).toMatchObject({ ok: false });
  });
});
