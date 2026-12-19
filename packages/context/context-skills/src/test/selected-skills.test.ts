import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ContextEngine, ContextSourceRegistry, requestRecords, type ContextSession } from "@actspace/context-engine";
import { createCoreContributors, prepareRuntimePromptSource } from "@actspace/prompt";
import { createSkillsSource } from "../source.js";

it("attaches one selection per user input, reuses it on retries and replay, and skips cleared selections", async () => {
  const root = await mkdtemp(join(tmpdir(), "context-skills-"));
  const path = join(root, ".actspace/skills/review/SKILL.md");
  const body = "---\nname: review\ndescription: Review changes\n---\nSELECTED_BODY\n" + "x".repeat(65536);
  try {
    await mkdir(join(root, ".actspace/skills/review"), { recursive: true });
    await writeFile(path, body);
    const source = await prepareRuntimePromptSource({ dataRoot: root, workspaceRoot: root, homeDir: root });
    const events: ContextSession["journal"]["events"][number][] = [];
    const entries: ContextSession["journal"]["surface"]["entries"][number][] = [];
    let selectedSkillIds = ["review", "review"];
    let mode = "agent";
    function start() {
      const session: ContextSession = {
        header: { sessionId: "s" }, journal: { events, surface: { entries, replaceGeneration: 0 } },
        get lastSeq() { return events.length - 1; },
        async append(value) {
          const event = { ...value, seq: events.length } as typeof events[number];
          events.push(event);
          return event;
        },
        async flush() {},
      };
      const sources = new ContextSourceRegistry();
      sources.register(createSkillsSource({ scopeId: "main", workspaceRoot: root,
        prompt: { createCoreContributors, resolveForTurn: async () => source },
      } as never));
      return new ContextEngine({ session, sources, resolve: request => ({
        request, content: { system: { sections: [], modelFacts: [] }, tools: [], conversation: session.journal.surface, supplements: [] },
        status: { throughJournalSeq: session.lastSeq, cycle: 0, paths: [], facts: [], plugins: { "actspace.loop": { selectedSkillIds, mode } } },
      }) });
    }
    function message(id: string, kind: "user" | "assistant" = "user") {
      entries.push({ node: { kind, messageId: id, content: id }, sourceEventSeqs: [events.length] });
      events.push({ seq: events.length, type: kind + "/message", data: { messageId: id }, surface: { kind: "append" } } as typeof events[number]);
    }
    let engine = start();
    async function request(turnId: string, stepId = "step", requestId = "r") {
      const context = await engine.getContext({ sessionId: "s", turnId, stepId, requestId, model: "model", routeId: "route", options: {} });
      const input = await engine.toLlmInput(context);
      const { systemPrompt } = requestRecords(context, input, {}, "c", "h");
      return { systemPrompt, messages: input.messages, supplements: context.content.supplements };
    }
    message("one");
    const first = await request("1");
    expect(first.systemPrompt.sections).toEqual([]);
    expect(JSON.stringify(first.systemPrompt)).not.toContain("SELECTED_BODY");
    expect(first.supplements).toHaveLength(1);
    expect(JSON.parse(first.supplements[0]!.text)).toEqual([{ id: "review", source: ".actspace/skills", digest: source.skills.get("review")!.contentDigest, content: body.slice(0, 65536) }]);
    expect(first.messages[2]).toMatchObject({ role: "user", content: expect.stringContaining("SELECTED_BODY") });
    await rm(path);
    expect(await request("1", "step", "retry")).toEqual(first);
    message("reply", "assistant");
    engine = start();
    expect((await request("1", "next")).messages).toEqual([...first.messages, { role: "assistant", content: "reply" }]);
    message("two");
    await expect(request("2")).rejects.toThrow("所选 Skill「review」已不可用");
    await writeFile(path, body);
    const second = await request("2");
    expect(second.systemPrompt).toEqual(first.systemPrompt);
    expect(second.messages.slice(-2)).toEqual([{ role: "user", content: "two" }, { role: "user", content: expect.stringContaining("SELECTED_BODY") }]);
    expect(second.supplements.map(item => item.afterEventSeq)).toEqual([0, 3]);
    selectedSkillIds = [];
    message("cleared");
    engine = start();
    const cleared = await request("3");
    expect(cleared.systemPrompt).toEqual(first.systemPrompt);
    expect(cleared.messages).toEqual([...second.messages, { role: "user", content: "cleared" }]);
    mode = "chat";
    expect(JSON.stringify((await request("4")).messages)).not.toContain("SELECTED_BODY");
    expect(events.filter(event => event.type === "plugin/actspace.context/supplement")).toHaveLength(2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
