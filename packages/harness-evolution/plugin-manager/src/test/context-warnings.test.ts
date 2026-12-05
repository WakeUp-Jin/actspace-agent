import { expect, it } from "vitest";
import { ContextTextRegistry } from "@actspace/context-texts";
import type { ContextTextBundle, ContextTextWarning } from "@actspace/shared";
import { contextReviewChanges } from "@actspace/harness-repo";
import { reviewContextWarnings } from "../context-warnings.js";

const id = "system/core/rules";
const path = `context/${id}.md`;
const warning: ContextTextWarning = { code: "user-content-changed", bundle: "warned", path, entryId: id, message: "Override disabled" };
const bundle = (name: string, order = 0): ContextTextBundle => ({ name, order, files: [{ path, entryId: id, mode: "append", text: name }] });
function views(old: ContextTextBundle[], next: ContextTextBundle[]) {
  const texts = new ContextTextRegistry();
  texts.register({ id, text: "Default", variables: [], resident: true, owner: { kind: "builtin", pluginId: "fixture" } });
  return { before: texts.preview(old), after: texts.preview(next) };
}

it("matches bundle plus path or registered entryId without leaking other bundles or global warnings", () => {
  const { before, after } = views([bundle("warned"), bundle("other", 1)], [bundle("warned"), bundle("other", 1)]);
  const warnings: ContextTextWarning[] = [warning, { ...warning, path: undefined }, { ...warning, path: "context/different.md" }, { ...warning, bundle: "other" }, { code: "resident-limit", message: "Global usage" }, { ...warning, bundle: undefined }];
  const paths = [`bundles/warned/${path}`];
  expect(reviewContextWarnings(warnings, paths, contextReviewChanges(before, after, paths), before, after)).toEqual(warnings.slice(0, 2));
  expect(after.snapshot().bundles).toHaveLength(2);
  expect(reviewContextWarnings([], paths, [], before, after)).toEqual([]);
});

it("keeps the warning when its bundle is enabled, but not when another bundle changes the same entry", () => {
  const { before, after } = views([], [bundle("warned")]);
  const paths = ["harness.yml"];
  expect(reviewContextWarnings([warning], paths, contextReviewChanges(before, after, paths), before, after)).toEqual([warning]);
  const other = views([bundle("warned")], [bundle("warned"), bundle("other", 1)]);
  expect(reviewContextWarnings([warning], paths, contextReviewChanges(other.before, other.after, paths), other.before, other.after)).toEqual([]);
});

it("keeps warnings for reordered contributions, including entryId-only warnings", () => {
  const { before, after } = views([bundle("warned"), bundle("other", 1)], [bundle("other"), bundle("warned", 1)]);
  const warnings = [warning, { ...warning, path: undefined }];
  const paths = ["harness.yml"];
  expect(reviewContextWarnings(warnings, paths, contextReviewChanges(before, after, paths), before, after)).toEqual(warnings);
});
