import { describe, expect, it } from "vitest";
import { ROSTER_SUMMARY_LIMIT } from "../texts.js";
import { globalAgent, headers, setup } from "./helpers.js";

const rosterOf = async (f: ReturnType<typeof setup>, id: string) =>
  ((await f.render(id)).at(-1)!.supplements ?? []).filter((s) => s.id === "space-roster");

describe("coordinator roster summary", () => {
  it("lists global Agents for the coordinator only, without members or local Agents", async () => {
    const f = setup(headers, {
      roster: [
        globalAgent("agt_writer", "写手", "写文档"),
        globalAgent("agt_worker", "Coder", "codes"),
        globalAgent("agt_local", "局部", "只在别处", { space: "spc_other" }),
      ],
    });
    const [lead] = await rosterOf(f, "lead");
    expect(lead!.text).toContain("- agt_writer: 写手 · 写文档");
    expect(lead!.text).not.toContain("agt_worker");
    expect(lead!.text).not.toContain("agt_local");
    expect(await rosterOf(f, "member")).toEqual([]);
    await f.dispose();
  });

  it("marks an external engine Agent with its engine", async () => {
    const f = setup(headers, {
      roster: [
        globalAgent("agt_writer", "写手", "写文档"),
        { ...globalAgent("agt_codex", "Codex", "写代码"), engine: "codex" },
      ],
    });
    const [lead] = await rosterOf(f, "lead");
    expect(lead!.text).toContain("- agt_codex: Codex · 写代码 · 外部引擎：codex");
    expect(lead!.text).toContain("- agt_writer: 写手 · 写文档");
    await f.dispose();
  });

  it("appends a new text when the roster changes, and the same text when nothing changed", async () => {
    const f = setup(headers, { roster: [globalAgent("agt_writer", "写手", "写文档")] });
    const first = (await rosterOf(f, "lead"))[0]!.text;
    expect((await rosterOf(f, "lead"))[0]!.text).toBe(first);
    expect((await rosterOf(f, "lead"))[0]!.text).toBe(first);
    // Nothing changed: the roster was listed once, not once per request.
    expect(f.roster.calls.list).toBe(1);
    f.roster.add(globalAgent("agt_ops", "运维", "管部署"));
    const added = (await rosterOf(f, "lead"))[0]!.text;
    expect(added).not.toBe(first);
    expect(added).toContain("agt_ops");
    expect(f.roster.calls.list).toBe(2);
    // A local Agent appearing does not move the version.
    f.roster.add(globalAgent("agt_tmp", "临时", "", { session: "ses_1" }));
    expect((await rosterOf(f, "lead"))[0]!.text).toBe(added);
    expect(f.roster.calls.list).toBe(2);
    f.roster.remove("agt_ops");
    expect((await rosterOf(f, "lead"))[0]!.text).not.toContain("agt_ops");
    await f.dispose();
  });

  it("drops an Agent from the list once it joins the Space", async () => {
    const f = setup(headers, { roster: [globalAgent("agt_writer", "写手", "写文档")] });
    expect((await rosterOf(f, "lead"))[0]!.text).toContain("agt_writer");
    f.infos.lead = {
      ...f.infos.lead!,
      version: 2,
      members: [...f.infos.lead!.members, { agentId: "agt_writer", name: "写手", description: "写文档", local: false }],
    };
    const [after] = await rosterOf(f, "lead");
    expect(after!.text).not.toContain("agt_writer");
    expect(after!.text).toContain("没有可以加进这个 Space");
    await f.dispose();
  });

  it("sorts by id before truncation regardless of input order and reports the omitted count", async () => {
    const roster = Array.from({ length: ROSTER_SUMMARY_LIMIT + 7 }, (_, i) => globalAgent(`agt_${i}`, `A${i}`, "d"));
    const f = setup(headers, { roster });
    const reversed = setup(headers, { roster: [...roster].reverse() });
    const [lead] = await rosterOf(f, "lead");
    expect(await rosterOf(reversed, "lead")).toEqual([lead]);
    expect(lead!.text.split("\n").filter(line => line.startsWith("- ")).map(line => line.slice(2).split(":")[0]))
      .toEqual(roster.map(agent => agent.id).sort().slice(0, ROSTER_SUMMARY_LIMIT));
    await reversed.dispose();
    expect(lead!.text.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(ROSTER_SUMMARY_LIMIT);
    expect(lead!.text).toContain("还有 7 个");
    await f.dispose();
  });
});
