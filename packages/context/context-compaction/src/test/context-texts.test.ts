import { ContextTextRegistry } from "@actspace/context-texts";
import { expect, it } from "vitest";
import { TEXTS, resolveText } from "../texts.js";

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

it("sends the overridden compaction system text", async () => {
  const { LlmCompactionSummarizer } = await import("../summarizer.js");
  const { EMPTY_LLM_USAGE } = await import("@actspace/llm-service");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  const id = "prompt/compaction/system";
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Compaction override" }] }]);
  let request: unknown;
  const summarizer = new LlmCompactionSummarizer({ routeId: "fixture", model: "fixture", getText: (id, vars) => texts.get(id, vars),
    recorder: { start: async () => ({ finish: async () => {} }) },
    llm: { prepareAsync: async (input: unknown) => { request = input; return { request: { requestId: "r", routeId: "fixture", model: "fixture" }, registration: { registrationId: "fixture", adapter: { adapterVersion: "fixture" } }, release: () => {}, dispatch: async () => (async function* () { yield { type: "done", usage: EMPTY_LLM_USAGE, stopReason: "stop", content: [{ type: "text", text: "summary" }] }; })() }; } } as never,
  });
  await summarizer.summarize([], { sessionId: "s" });
  expect(request).toMatchObject({ messages: [{ role: "system", content: "Compaction override" }, expect.any(Object)] });
});
