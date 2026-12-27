import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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

test("desktop main takes session and live helpers from a single client bundle", t => {
  const { root, write } = fixture(t);
  write("package.json", JSON.stringify({ dependencies: { "@actspace/client": "1" } }));
  write("src/main/index.ts", `
    import type { Session } from "@actspace/client/sessions";
    import { HostClient } from "@actspace/client/host";
    export { toolPreview, FixedRendererStreamAdapter } from "@actspace/client/desktop-main";
  `);
  checkDesktopRuntime(root);
  write("src/main/extra.ts", `
    import { toolPreview } from "@actspace/client/sessions";
    export { SubagentActivity } from "@actspace/client/live";
  `);
  assert.throws(() => checkDesktopRuntime(root), error => {
    for (const id of ["@actspace/client/sessions", "@actspace/client/live"]) assert.ok(error.message.includes(id), error.message);
    return true;
  });
});

test("the built desktop client bundles only the main process helpers", () => {
  const desktop = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));
  const entry = "@actspace/client/desktop-main";
  assert.ok(desktop.resolve(entry).endsWith(".cjs"));
  assert.deepEqual(Object.keys(desktop(entry)).sort(), [
    "FixedRendererStreamAdapter", "SubagentActivity", "approvalFileArgs", "createSubagentListState",
    "projectSubagentTranscript", "subagentListItems", "toolPreview",
  ]);
});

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

// `pnpm deploy --prod` installs by `dependencies`, not by what main imports. While the desktop depended on
// @actspace/agent-host for three functions, the app's own node_modules carried 116 packages (35.8 MB, the
// model SDKs among them) that main and preload could not reach.
// @actspace/engine-driver is listed on purpose. The Host protocol does not read or write the paths of Claude Code
// and Codex, so main itself reports the current one and runs `--version` on a chosen file. Main loads the driver
// on first use, not at startup (apps/desktop/src/main/test/engine-paths-startup.test.ts).
test("the desktop app installs these 19 packages and no others: nothing of the Host, no model SDK", () => {
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  const workspace = new Map();
  for (const group of readdirSync(join(repo, "packages"), { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    for (const name of readdirSync(join(repo, "packages", group.name))) {
      const file = join(repo, "packages", group.name, name, "package.json");
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      workspace.set(manifest.name, manifest);
    }
  }
  const installed = new Set();
  const visit = manifest => {
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      if (installed.has(name)) continue;
      installed.add(name);
      if (workspace.has(name)) visit(workspace.get(name));
    }
  };
  visit(JSON.parse(readFileSync(join(repo, "apps/desktop/package.json"), "utf8")));
  const expected = [
    "@actspace/client", "@actspace/cordis-adapter", "@actspace/engine-driver", "@actspace/host-lock", "@actspace/host-methods", "@actspace/python-runtime",
    "@actspace/sandbox", "@actspace/session-journal", "@actspace/session-persistence-jsonl", "@actspace/session-storage", "@actspace/shared",
    "@deepseek-ai/cordis", "@deepseek-ai/cordis-plugin-group", "@deepseek-ai/cordis-plugin-include", "@deepseek-ai/cordis-plugin-loader",
    "@deepseek-ai/cordis-plugin-timer", "pathe", "typescript", "ws",
  ];
  const added = [...installed].filter(name => !expected.includes(name)).sort();
  const dropped = expected.filter(name => !installed.has(name));
  assert.deepEqual({ added, dropped }, { added: [], dropped: [] },
    `桌面端 dependencies 连同各包的 dependencies 都会装进安装包里桌面端自己的 node_modules。多出来的：${added.join("、") || "无"}；不再装的：${dropped.join("、") || "无"}。` +
    "多出来的包主进程用不到的话，别让它进这条依赖链（把主进程要的那几个函数放到依赖少的包或入口里）；确实要装、或者少装了，再改这里的名单。");
});
