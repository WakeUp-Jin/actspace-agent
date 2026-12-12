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

function fixture() {
  let current: ReturnType<typeof invocation> | undefined;
  const source = createSpaceRemoteSource({
    getOpen: id => ({ header: { space: id === "visitor" ? visitor : undefined } }),
    activeMemberCall: () => current ? { context: current } : undefined,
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

it("renders the worker role, roster, file rules and notices from the active call only", async () => {
  const request = fixture();
  const [first] = await request("visitor", invocation("甲组", "新通知"));
  expect(first).not.toHaveProperty("tools");
  for (const text of ["甲组", "设计", "按任务编号工作", "send_file", "board_update"])
    expect(first).toMatchObject({ system: { sections: [{ content: expect.stringContaining(text) }] } });
  expect(first).toMatchObject({ supplements: [{ id: "space-board", text: expect.stringContaining("乙 · today：新通知") }] });
  const [next] = await request("visitor", invocation("乙组"));
  expect(next).toMatchObject({ system: { sections: [{ content: expect.stringContaining("乙组") }] } });
  expect(next).not.toHaveProperty("supplements");
  expect(await request("visitor")).toEqual([]);
});

it("does not inject another Space's prompt or upgrade the visiting worker to coordinator", async () => {
  const request = fixture();
  const input = invocation("甲组");
  input.space.spaceId = "other";
  expect(await request("visitor", input)).toEqual([]);
  input.space.spaceId = "sp";
  input.space.role = "coordinator";
  expect(await request("visitor", input)).toEqual([]);
});
