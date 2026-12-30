import { ContextTextRegistry } from "@actspace/context-texts";
import { expect, it, vi } from "vitest";
import { TEXTS, resolveText } from "../texts.js";

it("uses a Chat attachment's saved UTF-8 body without looking up or exporting a Host path", async () => {
  const { convertMessages } = await import("../conversion.js");
  const resolve = vi.fn(async () => ({ path: "C:\\host\\private.txt", mediaType: "text/plain" }));
  const artifact = { type: "artifact", label: "中文.txt", artifact: { artifactId: "file", mediaType: "text/plain" } };
  const messages = await convertMessages([{ role: "user", content: [{ ...artifact, text: "一\r\n二 📚" }] }], "s", { resolveArtifact: resolve });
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
  expect(JSON.stringify(await convertMessages(input, "s", { texts }))).toBe(JSON.stringify(await convertMessages(input, "s")));
  const id = "message/conversion/tool-result-missing";
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Missing override" }] }]);
  expect((await convertMessages(input, "s", { texts })).at(-1)?.content).toBe("Missing override");
});

it("bounds lookups to recent user images, keeps tool images private and omits unavailable bytes", async () => {
  const { convertMessages } = await import("../conversion.js");
  const image = (id: number) => ({ type: "artifact", artifact: { artifactId: String(id), mediaType: "image/png" } });
  const resolve = vi.fn(async (session: string, id: string) => {
    expect(session).toBe("owner");
    if (id === "11") throw new Error("sensitive diagnostic");
    return { path: "/original/" + id, mediaType: id === "10" ? "text/plain" : "image/png" };
  });
  const messages = await convertMessages([
    { role: "user", content: [...Array.from({ length: 12 }, (_, i) => image(i)), image(11)] },
    { role: "tool", callId: "c", content: [image(9)] },
  ], "owner", { resolveArtifact: resolve, includeUserImagePaths: true });
  expect(resolve).toHaveBeenCalledTimes(10);
  expect(JSON.stringify(messages[0])).toContain("/original/9");
  expect(JSON.stringify(messages[0])).toContain("unavailable");
  expect(JSON.stringify(messages[0])).not.toMatch(/sensitive diagnostic|\/original\/(10|11)|"artifactId":"1[01]"/);
  expect(messages[0].content[0]).toMatchObject({ type: "image", artifactId: "0" });
  expect(messages[1].content).toEqual([{ type: "image", artifactId: "9", mimeType: "image/png" }]);
});
