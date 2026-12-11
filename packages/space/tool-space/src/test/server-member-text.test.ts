import { expect, it } from "vitest";
import { TEXTS, textId } from "../texts.js";

it("registers the fixed sentence a server member sees (text id shared with the remote runner)", () => {
  expect(textId("serverMember")).toBe("system/space/server-member");
  expect(TEXTS.find((entry) => entry.id === "system/space/server-member")).toMatchObject({ text: expect.stringContaining("send_file"), resident: true });
});
