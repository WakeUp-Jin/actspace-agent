import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { startLocalEntrance } from "@actspace/local-entrance";
import { registerSpaceEntrance } from "../entrance-plugin.js";
import { actspaceCommandManual, workerRoleTextForCommands } from "../texts.js";
import { headers, output, setup } from "./helpers.js";
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function fixture() {
  const f = setup(headers);
  cleanup.push(() => f.dispose());
  const root = await mkdtemp(join(tmpdir(), "ee-tool-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const entrance = await startLocalEntrance({ dataRoot: root, skill: actspaceCommandManual });
  cleanup.push(() => entrance.close());
  const recordDelivery = vi.fn(async ({ path }: { path: string }) => ({ deliveryId: "delivery", path }));
  const remove = registerSpaceEntrance(entrance, { ...f.spaces, recordDelivery } as never, f.board.service);
  cleanup.push(async () => remove());
  const tokens = { member: entrance.issueToken("member").token, lead: entrance.issueToken("lead").token };
  const call = (method: string, params: unknown, who?: keyof typeof tokens) => new Promise<any>((resolve, reject) => {
    const socket = createConnection(entrance.address);
    let text = "";
    socket.on("error", reject);
    socket.on("connect", () => socket.write(`${JSON.stringify({ id: 1, method, params, ...(who ? { token: tokens[who] } : {}) })}\n`));
    socket.on("data", b => { text += b; if (text.includes("\n")) { socket.destroy(); resolve(JSON.parse(text)); } });
  });
  return { ...f, call, recordDelivery };
}
it("uses identical message sender/recipient and board operations for the tool and command", async () => {
  const f = await fixture();
  const message = { to: ["coordinator"], text: "ready" };
  const tool = await f.call("space.message", message, "member");
  expect(tool.result).toEqual(output(await f.tools.registry.capture("message_agents").executor.execute(message, { sessionId: "member" } as never)));
  expect(f.spaces.deliver.mock.calls[0]).toEqual(f.spaces.deliver.mock.calls[1]);
  const task = await f.board.service.addTask("spc_a", { kind: "coordinator" }, { title: "work", detail: "", assignee: "agt_worker" });
  const patch = { taskId: task.id, status: "done", note: "done" };
  expect((await f.call("space.board.update-task", patch, "member")).result).toEqual(output(await f.tools.registry.capture("board_update").executor.execute({ ...patch, op: "update_task" }, { sessionId: "member" } as never)));
  expect((await f.call("space.board.read", { section: "tasks", status: "done", assignee: "Coder" }, "member")).result).toEqual(output(await f.tools.registry.capture("board_read").executor.execute({ section: "tasks", status: "done", assignee: "Coder" }, { sessionId: "member" } as never)));
  const notice = await f.call("space.board.post-notice", { text: "notice" }, "member");
  expect(notice.result.text).toBe("notice");
  expect((await f.call("space.board.withdraw-notice", { noticeId: notice.result.id }, "member")).result.withdrawnAt).toBeDefined();
  expect((await f.call("space.board.read", {section:"notices",includeWithdrawn:true}, "member")).result.notices).toContainEqual(expect.objectContaining({id:notice.result.id}));
  expect((await f.call("space.present", { path: "report.md", description: "report" }, "member")).result).toEqual({ deliveryId: "delivery", path: "report.md" });
  expect(f.recordDelivery).toHaveBeenCalledWith({ sessionId: "member", path: "report.md", description: "report" });
});
it("preserves member/archival/board permissions and rejects extra parameters", async () => {
  const f = await fixture();
  expect((await f.call("space.message", { to: ["coordinator"], text: "x" })).error.code).toBe("MEMBER_ONLY");
  const task = await f.board.service.addTask("spc_a", { kind: "coordinator" }, { title: "other", detail: "", assignee: "other" });
  const args = { taskId: task.id, status: "done" };
  const direct = await f.tools.registry.capture("board_update").executor.execute({ ...args, op: "update_task" }, { sessionId: "member" } as never);
  expect((await f.call("space.board.update-task", args, "member")).error).toEqual((direct as any).failure && { code: (direct as any).failure.code, message: (direct as any).failure.message });
  expect((await f.call("space.board.update-task", { ...args, title: "unauthorized" }, "member")).error.code).toBe("BAD_REQUEST");
  f.infos.member = { ...f.infos.member!, archived: true };
  expect((await f.call("space.message", { to: ["coordinator"], text: "x" }, "member")).error.code).toBe("ARCHIVED");
});
it("publishes the command role and full manual without native tool names", () => {
  expect(workerRoleTextForCommands()).not.toMatch(/board_update|message_agents/);
  expect(workerRoleTextForCommands()).toContain("actspace space board post-notice");
  for (const command of ["message", "board", "update-task", "post-notice", "withdraw-notice", "present", "--skill", "--version"]) expect(actspaceCommandManual()).toContain(command);
});

it("registers the global entrance once, resolves registered texts, and disposes methods", async () => {
  const { apply, inject } = await import("../entrance-plugin.js");
  const { entranceManifest } = await import("../manifest.js");
  const { TEXTS } = await import("../texts.js");
  expect(inject).toEqual(entranceManifest.behaviors[0]?.injects);
  const f = setup(headers);
  cleanup.push(() => f.dispose());
  const handlers = new Map<string, any>(), texts = new Map<string, string>();
  const effects: Array<() => void> = [];
  const entrance = { register: (method: string, handler: unknown) => { expect(handlers.has(method)).toBe(false); handlers.set(method, handler); return () => handlers.delete(method); } };
  const services: Record<string, unknown> = {
    "local.entrance": entrance,
    "space.service": { ...f.spaces, recordDelivery: vi.fn() },
    "space.board": f.board.service,
    "context.texts": {
      register: (entry: { id: string; text: string }) => { texts.set(entry.id, entry.text); return () => texts.delete(entry.id); },
      get: (id: string) => { if (!texts.has(id)) throw new Error(`Unregistered text ${id}`); return texts.get(id); },
    },
  };
  apply({ get: (id: string) => services[id], effect: (factory: () => () => void) => effects.push(factory()) } as never);
  expect(handlers.size).toBe(6);
  expect(texts.size).toBe(TEXTS.length);
  expect(texts.get("system/space/actspace-command-manual")).toBe(actspaceCommandManual());
  await expect(handlers.get("space.message")({ to: ["coordinator"], text: "test" }, { kind: "member", sessionId: "member" })).resolves.toEqual({ messageId: "sent" });
  for (const dispose of effects.reverse()) dispose();
  expect(handlers.size).toBe(0); expect(texts.size).toBe(0);
});
