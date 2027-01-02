import assert from "node:assert/strict";
import test from "node:test";
import { scriptTestFiles, selectFiles } from "../run-script-tests.mjs";

test("两个脚本分片互斥，合起来恰好覆盖本地全量和新增文件，两个最重的套件分开", () => {
  const all = [...scriptTestFiles(), "scripts/test/newly-added.test.mjs"];
  const first = selectFiles(["--shard=1/2"], all);
  const second = selectFiles(["--shard=2/2"], all);
  assert.ok(first.includes("scripts/test/host-roundtrip-process.test.mjs"));
  assert.ok(second.includes("scripts/test/plugin-edit-process.test.mjs"));
  assert.deepEqual([...first, ...second].sort(), all.toSorted());
  assert.deepEqual(selectFiles([], all).sort(), all.toSorted());
});

test("点名不带入其他文件，拒绝越界、空片以及和点名混用", () => {
  const named = "scripts/test/host-receipt-process.test.mjs";
  assert.deepEqual(selectFiles([named]), [named]);
  for (const args of [["--shard=1/3"], ["--shard=0/2"], ["--shard=3/2"], ["--shard"], ["--shard=2/2", named], [named, "--shard=1/2"]]) {
    assert.throws(() => selectFiles(args), /shard/);
  }
  assert.throws(() => selectFiles(["--shard=2/2"], [named]), /空/);
});
