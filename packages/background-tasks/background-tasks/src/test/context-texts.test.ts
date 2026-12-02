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

it("puts the overridden lost summary inside the unchanged notification tags", async () => {
  const { renderLostNotification } = await import("../notification.js");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  const id = "message/background-task/lost-agent";
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Lost override {{taskId}}" }] }]);
  const output = renderLostNotification({ taskId: "a1", kind: "agent", description: "work" }, (id, vars) => texts.get(id, vars));
  expect(output).toContain("<summary>Lost override a1</summary>");
  expect(output).toMatch(/^<task_notification>\n/);
});
