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

it("sends the overridden title policy", async () => {
  const { SessionTitleBehavior } = await import("../session-title.js");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  const id = TEXTS[0].id;
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Title override" }] }]);
  let request: unknown;
  const snapshot = { metadata: { title: null } };
  const titles = new SessionTitleBehavior(() => snapshot as never, async input => { request = input; return { text: "title" } as never; }, (id, vars) => texts.get(id, vars));
  titles.prepare({ append: async () => {}, flush: async () => {} } as never, { sessionId: "s", content: "question" } as never, snapshot as never);
  await titles.dispose();
  expect(request).toMatchObject({ messages: [{ role: "system", content: "Title override" }, { role: "user", content: "question" }] });
});
