import { expect, it } from "vitest";
import { queueRestartNotice, restartNoticeText } from "../restart.js";
import { registerPluginEditNoticeTexts } from "../texts.js";
import { fakeContextTexts } from "./context-fixture.js";
import { tempDir, cleanTempDirs } from "./fixtures.js";
import { readApprovedState } from "@actspace/boot";
import { afterEach } from "vitest";
afterEach(cleanTempDirs);

it("stores notice variables and resolves an override installed after it was queued", async () => {
  const dataRoot = await tempDir();
  const texts = fakeContextTexts(); const stop = registerPluginEditNoticeTexts(texts);
  await queueRestartNotice(dataRoot, { at: "now", edit: "check", sessionId: "s", status: "applied", template: { id: "message/plugin-edit/applied", variables: { edit: "check", commit: "abc" } } });
  const queued = (await readApprovedState(dataRoot)).notices![0]!;
  expect(queued.text).toBeUndefined();
  texts.register({ id: "message/plugin-edit/applied", text: "覆盖后的通知：{{edit}} {{commit}}", variables: ["edit", "commit"], resident: false, owner: { kind: "builtin", pluginId: "fixture" } });
  expect(restartNoticeText(queued, (id, variables) => texts.get(id, variables))).toBe("覆盖后的通知：check abc");
  expect(restartNoticeText({ ...queued, template: undefined, text: "旧通知" }, () => { throw new Error("must not resolve old text"); })).toBe("旧通知");
  stop();
});
