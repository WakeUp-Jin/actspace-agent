// scripts/test/run-tests.test.mjs 用：子用例失败，失败前往 stderr 写了一行。
import assert from "node:assert/strict";
import test from "node:test";

test("outer", async (t) => {
  await t.test("inner", () => {
    console.error("child said why");
    assert.equal(1, 2);
  });
});
