import { describe, expect, it } from "vitest";
import { type SpaceSessionContext } from "@actspace/shared";
import { manifest } from "../manifest.js";
import { HISTORY_TOOL_NAME, NO_SPACE_TOOLS, SPACE_TOOL_NAMES, spaceToolPlan } from "../gate.js";
import { apply, inject } from "../plugin.js";
import { TOOL_SPACE_SERVICE } from "../service-keys.js";
import { DRAFTS, TEXTS, renderSpaceContext } from "../texts.js";
import { globalAgent, headers, output, setup } from "./helpers.js";

describe("Space tools lifecycle and session boundaries", () => {
  it("keeps inject and contributions aligned with its manifest", async () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toContain(TOOL_SPACE_SERVICE.id);
    expect(manifest.contributions.tools).toEqual([...SPACE_TOOL_NAMES.coordinator, HISTORY_TOOL_NAME]);
    const f = setup(headers);
    expect(f.assembly.kinds()).toContain("space");
    await f.dispose();
  });
  it("tells the coordinator to call members by roster name and to name new members by the scope they own", () => {
    expect(DRAFTS.coordinator).toContain("一律用成员名单里的名字，不用模型名或成员 id 代替");
    for (const rule of [
      "name 写它负责的范围",
      "不写「前端开发」这类分不出范围的工种名",
      "不写任务名、bug 名、模型名、编号或字母后缀",
      "不和现有成员重名",
      "description 必填",
      "这一次的任务写进 assign_task 的 detail",
    ])
      expect(DRAFTS.coordinator).toContain(rule);
    expect(DRAFTS.add_member).toContain("它负责的范围");
    expect(DRAFTS.add_member).toContain("不用任务名、bug 名、模型名或编号");
    expect(DRAFTS.add_member).not.toContain("可选填 description");
  });
  it("tells the coordinator to split a narrower member out of a broad one and to hand work to the most specific scope", () => {
    for (const rule of [
      "开始时范围划得大",
      "从里面分出范围更具体的成员",
      "原来的成员继续负责其余部分",
      "给范围最具体的那个",
      "同一块的活等它回报后再派",
      "可能共用 Space 工作目录",
    ])
      expect(DRAFTS.coordinator).toContain(rule);
  });
  it("sends the coordinator to members for investigations and never to subagent delegation tools", () => {
    expect(DRAFTS.coordinator).not.toMatch(/agent_fork|agent_preset|临时子智能体|改派给子智能体/);
    expect(DRAFTS.coordinator).toContain("即使用户把执行者叫作“子智能体”");
    expect(DRAFTS.coordinator).toContain("小的查找自己做");
    expect(DRAFTS.coordinator).toContain("大的调查派给成员");
    expect(DRAFTS.coordinator).toContain("别为一次查找就新建成员");
  });
  it("asks the coordinator to finish after dispatching all ready work and resume on notice", async () => {
    const f = setup(headers);
    try {
      const [{ tools }, prompt] = await f.render("lead");
      const system = JSON.stringify(prompt.system);
      expect(system).toContain("互不依赖的任务在同一轮派完");
      expect(system).toContain("收到前置任务的合格结果后再派");
      expect(system).toContain("立即结束本轮");
      expect(system).toContain("不要接手成员的调查、开发或验收");
      expect(system).not.toContain("盯到做完");
      expect(tools?.find(tool => tool.name === "assign_task")).toMatchObject({
        description: expect.stringContaining("只表示派发成功"),
      });
      expect(tools?.find(tool => tool.name === "message_agents")).toMatchObject({
        description: expect.stringContaining("无需等待回复"),
      });
    } finally {
      await f.dispose();
    }
  });
  it("ordinary sessions receive no Space tools, prompt, or supplement in their request", async () => {
    const f = setup(headers);
    expect(f.service.planFor("plain")).toBe(NO_SPACE_TOOLS);
    expect(f.service.planFor("missing")).toBe(NO_SPACE_TOOLS);
    const writes = await f.render("plain");
    expect(writes).toEqual([{ tools: [] }]);
    expect(f.service.planFor("lead").tools).toEqual(SPACE_TOOL_NAMES.coordinator);
    expect(f.service.planFor("member").tools).toEqual(["message_agents", "board_read", "board_update"]);
    expect(spaceToolPlan(undefined)).toBe(NO_SPACE_TOOLS);
    await f.dispose();
  });
  it("keeps role definitions and prompts stable across archive and restore", async () => {
    const f = setup(headers),
      worker = await f.render("member"),
      lead = await f.render("lead");
    expect(worker[0].tools?.map((t) => t.name).sort()).toEqual(["board_read", "board_update", "message_agents"]);
    expect(lead[0].tools?.map(t => t.name).sort()).toEqual([...SPACE_TOOL_NAMES.coordinator].sort());
    expect(JSON.stringify(worker[1].system)).toContain("你是这个 Space 的一名成员");
    // The Space instructions reach these sessions as a rule in the system prompt, so the supplement leaves them out.
    expect(worker[1].supplements?.[0].text).toContain("当前 Space：");
    expect(worker[1].supplements?.[0].text).not.toContain("Be careful");
    // Nobody has posted a notice yet: no board supplement at all.
    expect(worker[1].supplements).toHaveLength(1);
    f.infos.lead = { ...f.infos.lead, version: 2, instructions: "Changed", archived: true };
    const changed = await f.render("lead");
    expect(changed[0].tools).toEqual(lead[0].tools);
    expect(changed[1].system).toEqual(lead[1].system);
    f.infos.lead = { ...f.infos.lead, version: 3, archived: false };
    const restored = await f.render("lead");
    expect(restored[0].tools).toEqual(lead[0].tools);
    expect(restored[1].system).toEqual(lead[1].system);
    expect(changed[1].supplements?.[0].text).not.toContain("Changed");
    await f.dispose();
  });
  it("rejects Worker member management calls with an explicit reason, even through captured executors", async () => {
    const f = setup(headers);
    for (const name of ["add_member", "update_member", "suggest_keep"]) {
      const result = await f.tools.registry
        .capture(name)
        .executor.execute({ agentId: "agt_worker", text: "done" }, { sessionId: "member" } as never);
      expect(result).toMatchObject({
        status: "failed",
        failure: { code: "BOARD_PERMISSION_DENIED", message: expect.stringContaining("只有协调 Agent") },
      });
    }
    expect(f.spaces.addMember).not.toHaveBeenCalled();
    expect(f.spaces.suggestKeep).not.toHaveBeenCalled();
    await f.dispose();
  });
  it("passes member settings and preserves omitted fields on edits", async () => {
    const f = setup(headers);
    const options = { model: "test:one", reasoning_effort: "high", workDir: "app" };
    expect(await f.call("add_member", { name: "Dev", description: "App", guidance: "Build", ...options }, "lead")).toMatchObject({ status: "completed" });
    expect(f.spaces.addMember).toHaveBeenCalledWith("spc_a", { addedBy: "coordinator", create: {
      name: "Dev", description: "App", guidance: "Build", model: "test:one", reasoningEffort: "high", workDir: "app",
    } });
    expect(await f.call("update_member", { agentId: "agt_worker", description: "" }, "lead")).toMatchObject({ status: "completed" });
    expect(f.spaces.updateMember).toHaveBeenCalledWith("spc_a", "agt_worker", { description: "" });
    await f.dispose();
  });
  it("report_to_user is switched off: not registered, not offered, and the coordinator is told its last reply is the report", async () => {
    const f = setup(headers);
    expect(manifest.contributions.tools).not.toContain("report_to_user");
    expect(f.tools.registry.listDefinitions().map((tool) => tool.name)).not.toContain("report_to_user");
    expect(TEXTS.map((text) => text.id)).not.toContain("tool/report_to_user/description");
    expect(DRAFTS.coordinator).not.toContain("report_to_user");
    expect(DRAFTS.coordinator).toContain("最后一段回复会直接显示给用户");
    await f.dispose();
  });
  it("puts the delivered messageId in the message_agents result detail without changing what the model reads", async () => {
    const f = setup(headers);
    const result = await f.call("message_agents", { to: ["Coder"], text: "hello" }, "lead");
    expect(output(result)).toEqual({ messageId: "sent" });
    expect(result).toMatchObject({ detail: [{ label: "result", value: { messageId: "sent" } }] });
    await f.dispose();
  });
  it("routes messages by id or name and validates ambiguous, missing, and ordinary-session calls", async () => {
    const f = setup(headers),
      call = f.tools.registry.capture("message_agents").executor;
    expect(
      (await call.execute({ to: ["Coder", "coordinator"], text: "hello" }, { sessionId: "lead" } as never)).status,
    ).toBe("completed");
    expect(f.spaces.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { kind: "coordinator" },
        to: [{ kind: "agent", agentId: "agt_worker", name: "Coder" }, { kind: "coordinator" }],
      }),
    );
    expect((await call.execute({ to: ["unknown"], text: "hello" }, { sessionId: "member" } as never)).status).toBe(
      "failed",
    );
    expect((await call.execute({ to: ["coordinator"], text: "hello" }, { sessionId: "plain" } as never)).status).toBe(
      "failed",
    );
    await f.dispose();
  });
  it("lets the coordinator add a local member and suggest keeping it", async () => {
    const f = setup(headers);
    expect(
      (
        await f.tools.registry
          .capture("add_member")
          .executor.execute({ name: "Tester", description: "Menus", guidance: "Test carefully" }, { sessionId: "lead" } as never)
      ).status,
    ).toBe("completed");
    expect(f.spaces.addMember).toHaveBeenCalledWith("spc_a", {
      addedBy: "coordinator",
      create: { name: "Tester", description: "Menus", guidance: "Test carefully" },
    });
    expect(
      (
        await f.tools.registry
          .capture("suggest_keep")
          .executor.execute({ agentId: "agt_worker" }, { sessionId: "lead" } as never)
      ).status,
    ).toBe("completed");
    await f.dispose();
  });
  it.each([
    {
      args: { agentId: "", name: "Designer", description: "UI", guidance: "Review the menu" },
      input: { create: { name: "Designer", description: "UI", guidance: "Review the menu" } },
    },
    {
      args: { agentId: "agt_main", name: "", description: "", guidance: "" },
      input: { agentId: "agt_main" },
    },
    {
      args: { agentId: "  ", name: "Tester", description: " Menus ", guidance: "Test the menu" },
      input: { create: { name: "Tester", description: "Menus", guidance: "Test the menu" } },
    },
    {
      args: { name: " Tester ", description: "Menus", guidance: "Read the spec\n  - Check the menu\n" },
      input: { create: { name: "Tester", description: "Menus", guidance: "Read the spec\n  - Check the menu\n" } },
    },
    {
      args: { agentId: " agt_test ", name: " ", description: "\n", guidance: "\t" },
      input: { agentId: "agt_test" },
    },
  ])("ignores blank add_member placeholders for $args", async ({ args, input }) => {
    const f = setup(headers);
    expect(await f.call("add_member", args, "lead")).toMatchObject({ status: "completed" });
    expect(f.spaces.addMember).toHaveBeenCalledExactlyOnceWith("spc_a", { addedBy: "coordinator", ...input });
    await f.dispose();
  });
  it.each([
    {},
    { agentId: "", name: " ", description: "", guidance: "" },
    { name: "Tester", description: "Menus", guidance: " " },
    { description: "Menus", guidance: "Test carefully" },
    { name: "Tester", guidance: "Test carefully" },
    { name: "Tester", description: "  ", guidance: "Test carefully" },
    { agentId: "agt_test", name: "Tester", guidance: "Test carefully" },
    { agentId: "agt_test", guidance: "Test carefully" },
    { agentId: "agt_test", description: "Tester" },
    { agentId: "agt_main", model: "test:one" },
    { agentId: 123, name: "Tester", guidance: "Test carefully" },
  ])("rejects incomplete or conflicting add_member arguments without adding a member: %j", async (args) => {
    const f = setup(headers);
    expect(await f.call("add_member", args, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "INVALID_ARGUMENT" },
    });
    expect(f.spaces.addMember).not.toHaveBeenCalled();
    await f.dispose();
  });
  it("tells the coordinator what to write when a new member has no description", async () => {
    const f = setup(headers);
    const refused = await f.call("add_member", { name: "Tester", guidance: "Test carefully" }, "lead");
    expect(refused.failure?.message).toContain("负责什么、不负责什么");
    expect(f.spaces.addMember).not.toHaveBeenCalled();
    await f.dispose();
  });
  it("refuses to add an unavailable external engine Agent with the reason, and adds an available one", async () => {
    const engine = { ...globalAgent("agt_codex", "Codex", "写代码"), engine: "codex" } as ReturnType<typeof globalAgent>;
    const down = setup(headers, { roster: [engine], engineAvailability: () => ({ available: false, reason: "没找到 codex 命令" }) });
    const refused = await down.call("add_member", { agentId: "agt_codex" }, "lead");
    expect(refused.status).toBe("failed");
    expect(refused.failure?.message).toContain("Codex 现在用不了：没找到 codex 命令");
    expect(down.spaces.addMember).not.toHaveBeenCalled();
    await down.dispose();
    const up = setup(headers, { roster: [engine], engineAvailability: () => ({ available: true }) });
    expect((await up.call("add_member", { agentId: "agt_codex" }, "lead")).status).toBe("completed");
    expect(up.spaces.addMember).toHaveBeenCalledWith("spc_a", { addedBy: "coordinator", agentId: "agt_codex" });
    await up.dispose();
    // A Host without the capability does not check.
    const none = setup(headers, { roster: [engine] });
    expect((await none.call("add_member", { agentId: "agt_codex" }, "lead")).status).toBe("completed");
    await none.dispose();
  });
  it("requires dependencies and keeps two installed copies separate", async () => {
    expect(() => apply({ get: () => undefined } as never)).toThrow("requires session.runtime");
    const one = setup(headers),
      two = setup();
    expect(one.service).not.toBe(two.service);
    expect(two.service.planFor("lead").active).toBe(false);
    expect((await two.render("lead"))[0].tools).toEqual([]);
    await one.dispose();
    await two.dispose();
  });
  it("tells only a Worker in its own git worktree where it works", () => {
    const base: SpaceSessionContext = {
      spaceId: "spc_1",
      spaceName: "Build",
      instructions: "go",
      role: "worker",
      archived: false,
      self: { agentId: "agt_1", name: "Coder" },
      members: [],
      version: 1,
    };
    expect(renderSpaceContext(base)).not.toContain("工作树");
    const text = renderSpaceContext({
      ...base,
      worktree: { path: "/wt/1", branch: "actspace/wt-1", baseBranch: "main" },
    });
    expect(text).toContain("/wt/1");
    expect(text).toContain("actspace/wt-1");
    expect(text).toContain("main");
  });
  it("tells only the coordinator where the Space instructions file is and when to write to it", async () => {
    const f = setup(headers),
      path = "/home/u/.actspace/spaces/spc_a/AGENTS.md";
    type Section = { id: string; order: number; content: string; entry?: unknown };
    const sections = (writes: Awaited<ReturnType<typeof f.render>>) => (writes[1].system as { sections: Section[] }).sections;
    // A context without the path (the file is on another computer) adds nothing.
    expect(sections(await f.render("lead")).map((section) => section.id)).toEqual(["space-coordinator"]);
    f.infos.lead = { ...f.infos.lead, instructionsPath: path };
    f.infos.member = { ...f.infos.member, instructionsPath: path };
    const lead = await f.render("lead");
    expect(sections(lead).map((section) => section.id)).toEqual(["space-coordinator", "space-coordinator-instructions"]);
    const section = sections(lead)[1];
    expect(section.order).toBeGreaterThan(sections(lead)[0].order);
    expect(section.entry).toEqual({ id: "system/space/coordinator-instructions", variables: { path } });
    expect(section.content).toContain(`由你维护：${path}`);
    // The ordinary file tools do the writing; there is no tool of its own for it.
    for (const tool of ["read_file", "edit_file", "write_file"]) expect(section.content).toContain(tool);
    // report_to_user is switched off, so the coordinator says what it wrote in its last reply.
    expect(section.content).toContain("写完在这一轮的最后一段回复里告诉用户记了什么");
    expect(section.content).not.toContain("report_to_user");
    expect(f.service.planFor("lead").tools.filter((name) => /instruction/i.test(name))).toEqual([]);
    for (const rule of ["用户明确要你记下来", "即使没说要记", "只管这一次任务的要求", "密钥、令牌、密码", "不整份重写", "下一轮起对所有成员生效"])
      expect(section.content).toContain(rule);
    const worker = await f.render("member");
    expect(sections(worker).map((item) => item.id)).toEqual(["space-worker"]);
    expect(JSON.stringify(worker[1].system)).not.toContain(path);
    // What the file says is not part of this section: editing it leaves the coordinator's own sections as they were.
    f.infos.lead = { ...f.infos.lead, version: 2, instructions: "Changed" };
    expect((await f.render("lead"))[1].system).toEqual(lead[1].system);
    await f.dispose();
  });
  it("writes the Space instructions into the text for members that get no rule section, and no line when there are none", () => {
    const base: SpaceSessionContext = {
      spaceId: "spc_1",
      spaceName: "Build",
      instructions: "\n# 规矩\n- 用中文回复\n",
      role: "worker",
      archived: false,
      self: { agentId: "agt_1", name: "Coder" },
      members: [],
      version: 1,
    };
    expect(renderSpaceContext(base)).toBe(
      "当前 Space：Build\nSpace 指令（所有成员都要遵守）：\n# 规矩\n- 用中文回复\n你在这里是：成员 Coder（agt_1）\n成员（id: 名字 · 擅长什么）：\n",
    );
    for (const instructions of ["", "  \n"])
      expect(renderSpaceContext({ ...base, instructions })).toBe(
        "当前 Space：Build\n你在这里是：成员 Coder（agt_1）\n成员（id: 名字 · 擅长什么）：\n",
      );
  });
});
