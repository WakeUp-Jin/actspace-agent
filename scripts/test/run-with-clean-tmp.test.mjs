import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "run-with-clean-tmp.mjs");
/** 经包装脚本跑一段 Node 代码。代码用 `process.env.TMPDIR` 拿到包装脚本给的临时目录。 */
const run = (code) => spawnSync(process.execPath, [script, process.execPath, "-e", code], { encoding: "utf8" });

test("命令拿到一个空的临时目录，跑完后这个目录被删掉", () => {
  const result = run(`
    const { readdirSync } = require("node:fs");
    const { tmpdir } = require("node:os");
    const dir = process.env.TMPDIR;
    if (tmpdir() !== dir || process.env.TMP !== dir || process.env.TEMP !== dir) process.exit(3);
    if (readdirSync(dir).length !== 0) process.exit(4);
    console.log(dir);
  `);
  assert.equal(result.status, 0, result.stderr);
  const dir = result.stdout.trim();
  assert.ok(dir.length > 0);
  assert.equal(existsSync(dir), false);
});

test("命令成功但留下了临时目录：失败，按前缀列出数量，留下的东西被删掉", () => {
  const result = run(`
    const { mkdtempSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const dir = process.env.TMPDIR;
    for (let n = 0; n < 3; n++) mkdtempSync(join(dir, "doc-ws-"));
    mkdtempSync(join(dir, "place-"));
    writeFileSync(join(dir, ".git_signing_key_tmpAbCdEf"), "");
    console.log(dir);
  `);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /还剩 4 个没删的条目/);
  assert.match(result.stderr, /^\s+3 {2}doc-ws-\*$/m);
  assert.match(result.stderr, /^\s+1 {2}place-\*$/m);
  assert.doesNotMatch(result.stderr, /git_signing_key/);
  assert.equal(existsSync(result.stdout.trim()), false);
});

test("工具自己放的不算：以点开头的文件、Node 的编译缓存目录", () => {
  const result = run(`
    const { mkdirSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    writeFileSync(join(process.env.TMPDIR, ".tool-cache"), "");
    mkdirSync(join(process.env.TMPDIR, "node-compile-cache"));
  `);
  assert.equal(result.status, 0, result.stderr);
});

test("命令失败时原样返回它的退出码，不再列临时目录", () => {
  const result = run(`
    require("node:fs").mkdtempSync(require("node:path").join(process.env.TMPDIR, "doc-ws-"));
    process.exit(7);
  `);
  assert.equal(result.status, 7);
  assert.doesNotMatch(result.stderr, /没删的条目/);
});

test("不带命令时报用法", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /用法/);
});
