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


it("sends overridden batch denial and budget notices through the real loop", async () => {
  const { runToolStreamFixture } = await import("../testing.js");
  const texts = new ContextTextRegistry();
  for (const entry of TEXTS) texts.register(entry);
  texts.registerBundles(TEXTS.map(entry => ({ name: entry.id, order: 0, files: [{ entryId: entry.id, path: `context/${entry.id}.md`, mode: "replace" as const, text: `Loop override ${entry.id}` }] })));
  const getter = (id: string, vars?: import("@actspace/shared").ContextTextVariables) => texts.get(id, vars);
  const batch = await runToolStreamFixture({ extraToolCall: true, getText: getter });
  expect(JSON.stringify(batch.journal.filter(event => event.type === "tool/result"))).toContain("Loop override message/tool-batch/not-visible");
  const messages: string[] = [];
  await runToolStreamFixture({ maxSteps: 2, getText: getter, onMessages: values => { messages.push(JSON.stringify(values)); } });
  expect(messages.at(-1)).toContain("Loop override message/supplement/execution-budget");
});
