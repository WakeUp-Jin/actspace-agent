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

it("converts a missing tool result with the overridden model message", async () => {
  const { convertMessages } = await import("../conversion.js");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  const input = [{ role: "assistant", content: [{ type: "tool-call", callId: "c1", name: "read_file", arguments: "{}" }] }];
  expect(JSON.stringify(await convertMessages(input, "s", undefined, texts))).toBe(JSON.stringify(await convertMessages(input, "s")));
  const id = "message/conversion/tool-result-missing";
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Missing override" }] }]);
  expect((await convertMessages(input, "s", undefined, texts)).at(-1)?.content).toBe("Missing override");
});
