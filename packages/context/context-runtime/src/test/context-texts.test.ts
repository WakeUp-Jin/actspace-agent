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

it("writes the overridden runtime state to the model supplement", async () => {
  const { createRuntimeSource } = await import("../source.js");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: TEXTS[0].id, path: `context/${TEXTS[0].id}.md`, mode: "replace", text: "Runtime override {{mode}}" }] }]);
  const source = createRuntimeSource({ prompt: { createCoreContributors: () => [] } } as never, (id, vars) => texts.get(id, vars));
  const output: string[] = [];
  await source.get({ request: { sessionId: "s", turnId: "t" }, status: { plugins: {} } } as never, value => { for (const item of value.supplements ?? []) output.push(item.text); });
  expect(output).toEqual(["Runtime override agent"]);
});
