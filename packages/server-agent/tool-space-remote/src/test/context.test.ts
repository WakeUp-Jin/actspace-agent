import { expect, it } from "vitest";
import { createSpaceRemoteSource } from "../context.js";
import { SPACE_REMOTE_TOOL_NAMES } from "../gate.js";

const binding = { hostId: "remote", agentId: "agt_main", ownerHostId: "owner", pairingId: "p", spaceId: "sp", memberId: "m" };
const visitor = { spaceId: "sp", role: "worker" as const, binding };
function invocation(spaceName: string, text?: string) {
  return {
    space: {
      spaceId: "sp", spaceName, instructions: "按任务编号工作", archived: false, version: 1,
      role: "worker", self: { name: "乙", agentId: "worker" },
      members: [{ agentId: "worker", name: "乙", description: "设计", local: false }],
    },
    board: {
      version: text ? 1 : 0, text: text ?? "",
      notices: text ? [{ id: "N1", author: { kind: "worker", agentId: "worker" }, createdAt: "today", text }] : [],
    },
  };
}

function fixture(active?: () => ReturnType<typeof invocation>) {
  let current: ReturnType<typeof invocation> | undefined;
  const source = createSpaceRemoteSource({
    getOpen: id => ({ header: { space: id === "visitor" ? visitor : undefined } }),
    activeMemberCall: () => active ? { context: active() } : current ? { context: current } : {},
  }, id => id === "local");
  return async (sessionId: string, context?: ReturnType<typeof invocation>) => {
    current = context;
    const writes: unknown[] = [];
    const content = { tools: [...SPACE_REMOTE_TOOL_NAMES, "bash"].map(name => ({ name })) };
    await source.get({ request: { sessionId }, content } as never, patch => writes.push(patch));
    return writes;
  };
}

it("leaves local tool selection alone and hides visitor tools from an ordinary session", async () => {
  const request = fixture();
  expect(await request("local", invocation("甲"))).toEqual([]);
  expect(await request("plain", invocation("甲"))).toEqual([{ tools: [{ name: "bash" }] }]);
});

it("keeps worker and transfer rules fixed while active members and notices change independently of queued calls", async () => {
  const queue = [invocation("甲组", "新通知")];
  const request = fixture(() => queue[0]!);
  const [first] = await request("visitor");
  expect(first).not.toHaveProperty("tools");
  for (const text of ["send_file", "board_update"])
    expect(first).toMatchObject({ system: { sections: [{ content: expect.stringContaining(text) }] } });
  const system = (first as { system: unknown }).system;
  expect(JSON.stringify(system)).not.toMatch(/甲组|设计|按任务编号工作|新通知|乙/);
  expect(first).toMatchObject({ supplements: [
    { id: "space-info", text: expect.stringContaining("甲组") },
    { id: "space-board", text: expect.stringContaining("乙 · today：新通知") },
  ] });
  const queued = invocation("乙组");
  queued.space.instructions = "按优先级";
  queued.space.self.name = "小王";
  queued.space.members[0]!.name = "小王";
  queued.space.members[0]!.description = "测试";
  queue.push(queued);
  expect(await request("visitor")).toEqual([first]);
  queue.shift();
  const [next] = await request("visitor");
  expect(next).toEqual({ system, supplements: [expect.objectContaining({ id: "space-info",
    text: expect.stringMatching(/乙组[\s\S]*按优先级[\s\S]*小王[\s\S]*测试/) })] });
  queued.board.version++;
  expect(await request("visitor")).toMatchObject([{ system, supplements: [
    { id: "space-info" }, { id: "space-board", text: expect.stringContaining("没有有效") },
  ] }]);
  const optional = fixture();
  await optional("visitor", invocation("甲组"));
  expect(await optional("visitor")).toEqual([{ system, supplements: [] }]);
});

it("does not inject another Space's prompt or upgrade the visiting worker to coordinator", async () => {
  const request = fixture();
  const input = invocation("甲组");
  input.space.spaceId = "other";
  const fixed = await request("visitor");
  expect(fixed).toMatchObject([{ system: { sections: [{ id: "space-remote" }] }, supplements: [] }]);
  expect(await request("visitor", input)).toEqual(fixed);
  input.space.spaceId = "sp";
  input.space.role = "coordinator";
  expect(await request("visitor", input)).toEqual(fixed);
});
