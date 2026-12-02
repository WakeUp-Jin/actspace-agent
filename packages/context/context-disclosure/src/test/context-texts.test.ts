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


it("writes overridden navigation into the model supplement", async () => {
  const { createDisclosureSource } = await import("../plugin.js");
  const texts = new ContextTextRegistry();
  for (const entry of TEXTS) texts.register(entry);
  const context = { status: { paths: [], sleepingDirectory: { path: "/sleeping.md" } } } as never;
  const outputs: unknown[] = [];
  const source = createDisclosureSource((id, vars) => texts.get(id, vars));
  await createDisclosureSource().get(context, value => { outputs.push(value); });
  await source.get(context, value => { outputs.push(value); });
  expect(outputs[1]).toEqual(outputs[0]);
  const id = "message/supplement/navigation-sleeping";
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Navigation override {{indexPath}}" }] }]);
  await source.get(context, value => { outputs.push(value); });
  expect(JSON.stringify(outputs[2])).toContain("Navigation override");
});
