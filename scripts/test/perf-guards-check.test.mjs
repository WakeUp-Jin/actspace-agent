import assert from "node:assert/strict";
import test from "node:test";
import { checkPerfGuards, guardFiles, guardState } from "../check-perf-guards.mjs";

const source = [
  'import { it, describe } from "vitest";',
  'describe("store", () => {',
  '  it("keeps appends cheap", () => {});',
  '  it.each([1_000, 10_000])("reads nothing for %i events", (size) => {});',
  '  it.each(cases.map((entry) => [entry.id, entry] as const))("renders %s once", () => {});',
  '  it.skip("parked guard", () => {});',
  '  it.skipIf(process.platform === "win32")("posix only guard", () => {});',
  "  it(`$" + "{name}：不超过每帧的 1/4`, () => {});",
  `  it("keeps the user's draft", () => {});`,
  "  it(",
  '    "wraps a long title onto its own line",',
  "    () => {},",
  "  );",
  '  it.fails("known broken guard", () => {});',
  '  test("process guard", { timeout: 120_000 }, async (t) => {});',
  '  test("process guard parked", { skip: !process.env.LIVE, timeout: 5 }, async () => {});',
  '  audit("not a case either", () => {});',
  '  // keeps appends cheap is also mentioned in this comment',
  '  const label = "not a case title";',
  "});",
].join("\n");

test("按标题找守卫用例：普通、each、模板标题都认，注释和普通字符串不算", () => {
  assert.equal(guardState(source, "keeps appends cheap"), "runs");
  assert.equal(guardState(source, "reads nothing for"), "runs");
  assert.equal(guardState(source, "renders %s once"), "runs");
  assert.equal(guardState(source, "不超过每帧的 1/4"), "runs");
  assert.equal(guardState(source, "draft"), "runs");
  assert.equal(guardState(source, "wraps a long title"), "runs");
  assert.equal(guardState(source, "parked guard"), "gated");
  assert.equal(guardState(source, "posix only guard"), "gated");
  assert.equal(guardState(source, "known broken guard"), "gated");
  assert.equal(guardState(source, "process guard"), "runs");
  assert.equal(guardState(source, "process guard parked"), "gated");
  assert.equal(guardState(source, "not a case title"), null);
  assert.equal(guardState(source, "not a case either"), null);
  assert.equal(guardState(source, "no such case"), null);
});

test("清单检查：文件、用例都在且无条件跑才算过", () => {
  const files = {
    "a.test.ts": source,
    "whole.scale.test.ts": 'it("reads the same number for 1k and 10k", () => {});',
    "whole-skipped.test.ts": 'it("one", () => {});\nit.skip("two", () => {});',
    "group-gated.test.ts": 'describe.runIf(process.env.PERF === "1")("bench", () => { it("is fast", () => {}); });',
    "only.test.ts": 'it.only("focused", () => {});\nit("other", () => {});',
    "empty.test.ts": "export const nothing = 1;",
  };
  const read = (file) => files[file] ?? null;
  const guard = (id, tests, what = "做了什么") => ({ id, what, tests });

  assert.deepEqual(checkPerfGuards({ guards: [guard("ok", [{ file: "a.test.ts", name: "keeps appends cheap" }, { file: "whole.scale.test.ts" }])] }, read), []);

  const problems = checkPerfGuards({
    guards: [
      guard("missing-file", [{ file: "gone.test.ts", name: "x" }]),
      guard("missing-case", [{ file: "a.test.ts", name: "no such case" }]),
      guard("skipped-case", [{ file: "a.test.ts", name: "parked guard" }]),
      guard("conditional-case", [{ file: "a.test.ts", name: "posix only guard" }]),
      guard("whole-skipped", [{ file: "whole-skipped.test.ts" }]),
      guard("group-gated", [{ file: "group-gated.test.ts", name: "is fast" }]),
      guard("only", [{ file: "only.test.ts", name: "other" }]),
      guard("empty", [{ file: "empty.test.ts" }]),
      guard("no-tests", []),
      guard("only", [{ file: "whole.scale.test.ts" }]),
      guard("no-what", [{ file: "whole.scale.test.ts" }], " "),
    ],
  }, read);
  const expected = [
    [/^守卫 missing-file：gone\.test\.ts 不存在/, 1],
    [/^守卫 missing-case：a\.test\.ts 里找不到标题含「no such case」的用例/, 1],
    [/^守卫 skipped-case：a\.test\.ts 的「parked guard」被跳过或带了条件/, 1],
    [/^守卫 conditional-case：a\.test\.ts 的「posix only guard」被跳过或带了条件/, 1],
    [/^守卫 whole-skipped：whole-skipped\.test\.ts 整个文件都是守卫，但里面有 1 处无条件跳过/, 1],
    [/^守卫 group-gated：group-gated\.test\.ts 里有整组跳过或按条件才跑的 describe/, 1],
    [/^守卫 only：only\.test\.ts 里有 \.only/, 1],
    [/^守卫 empty：empty\.test\.ts 里没有用例/, 1],
    [/^守卫 no-tests：没有登记测试/, 1],
    [/^守卫 only：id 重复/, 1],
    [/^守卫 no-what：要写 id 和 what/, 1],
  ];
  for (const [pattern, count] of expected) assert.equal(problems.filter((problem) => pattern.test(problem)).length, count, `${pattern}\n${problems.join("\n")}`);
  assert.equal(problems.length, expected.length, problems.join("\n"));
});

test("列出清单里的守卫文件，去重排序", () => {
  assert.deepEqual(guardFiles({ guards: [{ tests: [{ file: "b.test.ts" }, { file: "a.test.ts", name: "x" }] }, { tests: [{ file: "b.test.ts", name: "y" }] }, {}] }), ["a.test.ts", "b.test.ts"]);
});
