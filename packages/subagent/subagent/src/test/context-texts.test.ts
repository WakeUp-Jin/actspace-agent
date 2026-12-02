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

it("uses a live override in subagent sync results and first-task guidance", async () => {
  const { createSubagentMessages } = await import("../messages.js");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  const messages = createSubagentMessages((id, vars) => texts.get(id, vars));
  const input = { agentId: "a1", description: "task", transcriptPath: "/transcript", status: "completed" as const, result: "answer", truncated: false };
  expect(messages.syncResult(input)).toBe(createSubagentMessages().syncResult(input));
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: "message/subagent/sync-result-2", path: "context/message/subagent/sync-result-2.md", mode: "replace", text: "Sync override {{agentId}}" }] }]);
  expect(messages.syncResult(input)).toContain("Sync override a1");
});
