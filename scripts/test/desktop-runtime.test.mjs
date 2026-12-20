import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkDesktopRuntime } from "../check-desktop-runtime.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "desktop-imports-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (file, source) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), source);
  };
  write("package.json", JSON.stringify({ dependencies: { "@app/client": "1" }, devDependencies: { "@app/runtime": "1" } }));
  write("src/main/index.ts", 'import { type Settings, start } from "@app/client/start"; start();');
  write("src/preload/index.ts", 'import { contextBridge } from "electron";');
  return { root, write };
}

test("both desktop entry areas reject development-only and undeclared runtime requests", t => {
  const { root, write } = fixture(t);
  write("src/main/feature.ts", 'import { preview } from "@app/runtime"; preview();');
  write("src/preload/sub.ts", 'export { foo } from "missing/bar";');
  write("src/main/lazy.ts", 'async function load() { return import("lazy"); }');
  write("src/main/cjs.ts", 'import ws = require("socket"); const mod = require("plain");');
  assert.throws(() => checkDesktopRuntime(root), error => {
    for (const message of ["@app/runtime (devDependencies only", "missing/bar (undeclared", "lazy (undeclared",
      "socket (undeclared", "plain (undeclared"]) assert.ok(error.message.includes(message), error.message);
    return true;
  });
});

test("types, tests, local paths, Node and Electron need no production entry", t => {
  const { root, write } = fixture(t);
  write("src/main/test/fixture.ts", 'import "@app/runtime";');
  write("src/preload/example.test.ts", 'import "test-only";');
  write("src/main/types.ts", `
    import type { A } from "@app/runtime";
    import { type B, type C as D } from "@app/runtime/types";
    export type { E } from "other";
    type F = import("declarations").F;
    import "node:os";
    import fs = require("fs");
    export * from "./local";
  `);
  checkDesktopRuntime(root);
  write("src/preload/side-effect.ts", 'import "@app/runtime/feature";');
  assert.throws(() => checkDesktopRuntime(root), /@app\/runtime\/feature .*devDependencies only/);
});

test("a production entry that neither entry area loads is rejected", t => {
  const { root, write } = fixture(t);
  const declare = dependencies => write("package.json", JSON.stringify({ dependencies, devDependencies: { "@app/runtime": "1" } }));
  declare({ "@app/client": "1", "ui-kit": "1", "@ui/icons": "1", "types-only": "1" });
  write("src/renderer/App.tsx", 'import { Button } from "ui-kit"; import "@ui/icons/close";');
  write("src/main/test/fixture.ts", 'import "ui-kit";');
  write("src/main/types.ts", 'import type { T } from "types-only";');
  assert.throws(() => checkDesktopRuntime(root), error => {
    for (const name of ["ui-kit", "@ui/icons", "types-only"]) {
      assert.ok(error.message.includes(`package.json: ${name} (dependencies entry that main and preload never load`), error.message);
    }
    assert.ok(!error.message.includes("@app/client"), error.message);
    return true;
  });
  write("src/preload/icons.ts", 'import "@ui/icons/close";');
  write("src/main/cjs.ts", 'import kit = require("ui-kit"); const types = require("types-only/runtime");');
  checkDesktopRuntime(root);
  // The packaged tree is checked one way only: its preload bundle no longer names what it inlined.
  write("out/dist-electron/main/index.js", 'require("@app/client/start");');
  write("out/dist-electron/preload/index.bundle.js", 'require("electron");');
  write("out/node_modules/@app/client/start.js", "");
  checkDesktopRuntime(root, join(root, "out"));
});

test("pruned package must resolve from its own tree, including subpaths and preload bundle", t => {
  const { root, write } = fixture(t);
  function tree(dir) {
    write(`${dir}/dist-electron/main/index.js`, 'require("./feature");');
    write(`${dir}/dist-electron/main/feature.js`, 'require("@app/client/start");');
    write(`${dir}/dist-electron/preload/index.bundle.js`, 'require("electron"); require("@app/client/bridge");');
    return () => checkDesktopRuntime(root, join(root, dir));
  }
  const check = tree("pruned");
  write("node_modules/@app/client/start.js", "");
  assert.throws(check, /@app\/client\/start resolves outside deployment/);
  assert.throws(check, /@app\/client\/bridge \(MODULE_NOT_FOUND\)/);
  write("deploy/node_modules/@app/client/start.js", 'throw new Error("must never load this file");');
  write("deploy/node_modules/@app/client/bridge.js", "");
  tree("deploy")();
  write("private/node_modules/@app/client/package.json", JSON.stringify({ exports: { "./bridge": "./bridge.js" } }));
  assert.throws(tree("private"), /@app\/client\/start \(ERR_PACKAGE_PATH_NOT_EXPORTED\)/);
});
