import { ContextTextRegistry } from "@actspace/context-texts";
import { expect, it } from "vitest";
import { TEXTS, resolveText } from "../texts.js";
import { createRuntimeSource } from "../source.js";
import { ContextSourceRegistry, requestRecords, type Context } from "@actspace/context-engine";
import { createCoreContributors } from "@actspace/prompt";

it.each(TEXTS.map(entry => [entry.id, entry] as const))("renders the original and live context override: %s", (id, entry) => {
  const texts = new ContextTextRegistry();
  const withdraw = texts.register(entry);
  const variables = Object.fromEntries(entry.variables.map(key => [key, `${key}-fixture`]));
  const getText = (key: string, values?: import("@actspace/shared").ContextTextVariables) => texts.get(key, values);
  const original = resolveText(id, variables);
  expect(resolveText(id, variables, getText)).toBe(original);
  const remove = texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", base: texts.entry(id)!.defaultDigest, text: "override fixture" }] }]);
  expect(resolveText(id, variables, getText)).toBe("override fixture");
  remove();
  expect(resolveText(id, variables, getText)).toBe(original);
  withdraw();
  expect(() => resolveText(id, variables, getText)).toThrow("Unknown context text");
});

it("writes the overridden runtime state to the model supplement", async () => {
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: TEXTS[0].id, path: `context/${TEXTS[0].id}.md`, mode: "replace", text: "Runtime override {{mode}}" }] }]);
  const source = createRuntimeSource({ prompt: { createCoreContributors: () => [] } } as never, (id, vars) => texts.get(id, vars));
  const output: string[] = [];
  await source.get({ request: { sessionId: "s", turnId: "t" }, status: { plugins: {} } } as never, value => { for (const item of value.supplements ?? []) output.push(item.text); });
  expect(output).toEqual(["Runtime override agent"]);
});

it("changes only the runtime supplement on installation or workspace switch and isolates Chat", async () => {
  const texts = new ContextTextRegistry();
  TEXTS.forEach(entry => { texts.register(entry); });
  let installed = false;
  let root = "/a";
  const registry = new ContextSourceRegistry();
  registry.register(createRuntimeSource({
    scopeId: "main", agent: { id: "main" }, get workspaceRoot() { return root; },
    prompt: { createCoreContributors },
    scripting: { scratchDirectory: (id: string) => `/data/tmp/scripts/${id}`, python: {
      version: "3", corePackages: ["pypdf"], extensionPackages: ["numpy"], extensionInstalled: () => installed,
    } },
  } as never, (id, vars) => texts.get(id, vars)));
  async function assemble(mode: string, turnId: string) {
    const context: Context = await registry.apply({
      request: { sessionId: "s", turnId, requestId: "r", routeId: "route", model: "m", options: {} },
      content: { system: { sections: [], modelFacts: [] }, tools: [], supplements: [], conversation: { replaceGeneration: 0, entries: [] } },
      status: { throughJournalSeq: -1, cycle: 0, paths: [], facts: [], plugins: { "actspace.loop": { mode } } },
    });
    const { systemPrompt } = requestRecords(context, { ...context.request, tools: [] }, {}, "c", "h");
    return { systemPrompt, text: context.content.supplements[0]!.text };
  }
  const first = await assemble("agent", "t1");
  expect(first.text).toContain('workspaceRoot="/a"; dataExtension.installed=false');
  installed = true;
  const second = await assemble("agent", "t1");
  expect(second.text).toContain("dataExtension.installed=true");
  root = "/b";
  const third = await assemble("agent", "t2");
  expect(third.text).toContain('workspaceRoot="/b"');
  expect(second.systemPrompt).toEqual(first.systemPrompt);
  expect(third.systemPrompt).toEqual(first.systemPrompt);
  expect(JSON.stringify(first.systemPrompt)).not.toMatch(/workspace|dataExtension|numpy/);
  expect(JSON.stringify(await assemble("chat", "t3"))).not.toMatch(/workspace|dataExtension|scripts|pypdf/);
});
