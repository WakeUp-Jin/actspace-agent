import { ContextTextRegistry } from "@actspace/context-texts";
import { expect, it, vi } from "vitest";
import { TEXTS, resolveText } from "../texts.js";

it("uses a Chat attachment's saved UTF-8 body without looking up or exporting a Host path", async () => {
  const { convertMessages } = await import("../conversion.js");
  const resolve = vi.fn(async () => ({ path: "C:\\host\\private.txt", mediaType: "text/plain" }));
  const artifact = { type: "artifact", label: "中文.txt", artifact: { artifactId: "file", mediaType: "text/plain" } };
  const messages = await convertMessages([{ role: "user", content: [{ ...artifact, text: "一\r\n二 📚" }] }], "s", resolve);
  expect(resolve).not.toHaveBeenCalled();
  expect(JSON.stringify(messages)).not.toContain("private.txt");
  expect(messages[0]?.content).toEqual([{ type: "text", text: '<attached_file name="中文.txt" media_type="text/plain">\n一\r\n二 📚\n</attached_file>' }]);
});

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
