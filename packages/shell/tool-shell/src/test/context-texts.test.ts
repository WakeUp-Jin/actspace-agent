import { ContextTextRegistry } from "@actspace/context-texts";
import { expect, it } from "vitest";
import { bashDefinitions } from "../plugin.js";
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

it("explains blockMs and asks the model not to stack heavy commands behind a background one", () => {
  const schema = bashDefinitions("darwin")[0]!.definition.inputSchema as { readonly properties: { readonly blockMs: { readonly description?: string } } };
  expect(schema.properties.blockMs.description).toContain("keeps running as a background task");
  const started = resolveText("message/tool-result/shell-background-started");
  expect(started).not.toContain("continue with other work");
  expect(started).toContain("before starting another heavy command");
});
