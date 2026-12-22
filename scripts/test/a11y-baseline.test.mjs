import assert from "node:assert/strict";
import test from "node:test";
import { compareWithBaseline, rewriteBaseline, totalOf } from "../../apps/desktop/scripts/a11y-baseline.mjs";

const known = new Set(["empty-light", "empty-dark", "settings-light", "settings-dark"]);
const all = known;
const baseline = {
  "color-contrast": { "empty-dark": 2 },
  region: { "empty-light": 3, "empty-dark": 3 },
};

test("比基线多的报错：数变大、规则是新的、场景是新的", () => {
  const counts = {
    "color-contrast": { "empty-dark": 3, "settings-dark": 1 },
    region: { "empty-light": 3, "empty-dark": 3 },
    "aria-allowed-attr": { "empty-light": 1 },
  };
  assert.deepEqual(compareWithBaseline(counts, baseline, all, known), {
    errors: [
      { rule: "aria-allowed-attr", name: "empty-light", count: 1, limit: 0 },
      { rule: "color-contrast", name: "empty-dark", count: 3, limit: 2 },
      { rule: "color-contrast", name: "settings-dark", count: 1, limit: 0 },
    ],
    notices: [],
  });
});

test("和基线一样就什么都不报", () => {
  assert.deepEqual(compareWithBaseline(baseline, baseline, all, known), { errors: [], notices: [] });
});

test("比基线少的只提示收紧：数变小，或这条规则在这个场景里已经没有了", () => {
  const counts = { region: { "empty-light": 1, "empty-dark": 3 } };
  assert.deepEqual(compareWithBaseline(counts, baseline, all, known), {
    errors: [],
    notices: ["empty-light 的 region 从 3 处降到 1 处", "empty-dark 的 color-contrast 从 2 处降到 0 处"],
  });
});

test("只跑了一部分场景：没跑的场景不当成修好了", () => {
  const ran = new Set(["empty-light"]);
  assert.deepEqual(compareWithBaseline({ region: { "empty-light": 3 } }, baseline, ran, known), { errors: [], notices: [] });
});

test("基线里记着已经没有的场景：提示删掉", () => {
  const stale = { ...baseline, region: { ...baseline.region, "gone-light": 2 } };
  assert.deepEqual(compareWithBaseline(baseline, stale, all, known).notices, ["gone-light 的 region：已经没有这个场景"]);
});

test("改写基线：跑过的换成这次的数，没跑的原样留着，没有的场景和降到 0 的规则删掉", () => {
  const stale = { ...baseline, region: { ...baseline.region, "gone-light": 2 } };
  const ran = new Set(["empty-dark", "settings-light"]);
  const counts = { region: { "empty-dark": 1 }, "label-content-name-mismatch": { "settings-light": 3 } };
  assert.deepEqual(rewriteBaseline(counts, stale, ran, known), {
    "label-content-name-mismatch": { "settings-light": 3 },
    region: { "empty-dark": 1, "empty-light": 3 },
  });
});

test("改写基线：规则和场景按名字排序，改一处的 diff 只有一行", () => {
  const counts = { region: { "settings-light": 1, "empty-light": 1 }, "aria-allowed-attr": { "empty-light": 1 } };
  const next = rewriteBaseline(counts, {}, all, known);
  assert.deepEqual(Object.keys(next), ["aria-allowed-attr", "region"]);
  assert.deepEqual(Object.keys(next.region), ["empty-light", "settings-light"]);
});

test("合计：所有规则、所有场景的数加起来", () => {
  assert.equal(totalOf(baseline), 8);
  assert.equal(totalOf({}), 0);
});
