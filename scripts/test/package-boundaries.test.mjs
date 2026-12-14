import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("workspace package boundaries are acyclic and public-exported", () => {
  const output = execFileSync(process.execPath, ["scripts/check-package-boundaries.mjs"], { encoding: "utf8" });
  assert.match(output, /package boundary check passed \([1-9]\d* workspace package manifests\)/);
});

test("an empty workspace cannot pass the package boundary check", async () => {
  const root = await mkdtemp(join(tmpdir(), "ActSpace 空目录 "));
  try {
    const result = spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], {
      encoding: "utf8", env: { ...process.env, ACTSPACE_PACKAGE_BOUNDARY_ROOT: root },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No workspace package manifests found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("loadable plugin packages require a lifecycle contract", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-package-boundary-"));
  try {
    const pluginRoot = join(root, "packages", "example", "example-plugin");
    await mkdir(join(pluginRoot, "src"), { recursive: true });
    await writeFile(join(pluginRoot, "package.json"), JSON.stringify({
      name: "@actspace/example-plugin",
      private: true,
      type: "module",
      exports: {
        ".": "./dist/index.js",
        "./manifest": "./dist/manifest.js",
        "./plugin": "./dist/plugin.js",
      },
    }));
    await writeFile(join(pluginRoot, "src", "index.ts"), "export {};\n");
    await writeFile(join(pluginRoot, "src", "manifest.ts"), "export const manifest = {};\n");
    await writeFile(join(pluginRoot, "src", "plugin.ts"), "export const activate = () => ({ dispose() {} });\n");

    const result = spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, ACTSPACE_PACKAGE_BOUNDARY_ROOT: root },
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /missing a lifecycle\.test\/spec\.ts contract/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("desktop IPC contract types are only importable from client-surface packages", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-ipc-boundary-"));
  try {
    const sharedRoot = join(root, "packages", "util", "shared");
    await mkdir(join(sharedRoot, "src", "ipc"), { recursive: true });
    await writeFile(join(sharedRoot, "package.json"), JSON.stringify({ name: "@actspace/shared", private: true, exports: { ".": "./dist/index.js" } }));
    await writeFile(join(sharedRoot, "src", "ipc", "index.ts"), "export * from \"./sessions\";\n");
    await writeFile(join(sharedRoot, "src", "ipc", "sessions.ts"), "export type SessionListInput = { limit: number };\nexport interface SessionListPage { items: string[] }\n");
    await writeFile(join(sharedRoot, "src", "index.ts"), "export * from \"./ipc\";\nexport type SessionId = string;\n");

    const packageJson = (name) => JSON.stringify({ name, private: true, type: "module", exports: { ".": "./dist/index.js" } });
    const violating = join(root, "packages", "core", "example-core");
    await mkdir(join(violating, "src"), { recursive: true });
    await writeFile(join(violating, "package.json"), packageJson("@actspace/example-core"));
    await writeFile(join(violating, "src", "index.ts"), [
      "import type { SessionId, SessionListInput as Input } from \"@actspace/shared\";",
      "type Page = import(\"@actspace/shared\").SessionListPage;",
      "export type Ok = [SessionId, Input, Page];",
      "",
    ].join("\n"));

    const permitted = join(root, "packages", "host", "example-host");
    await mkdir(join(permitted, "src"), { recursive: true });
    await writeFile(join(permitted, "package.json"), packageJson("@actspace/example-host"));
    await writeFile(join(permitted, "src", "index.ts"), "import type { SessionListInput } from \"@actspace/shared\";\nexport type Ok = SessionListInput;\n");

    const result = spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, ACTSPACE_PACKAGE_BOUNDARY_ROOT: root },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /@actspace\/example-core: desktop IPC contract \(SessionListInput, SessionListPage\) imported in packages\/core\/example-core\/src\/index\.ts/);
    assert.doesNotMatch(result.stderr, /SessionId/);
    assert.doesNotMatch(result.stderr, /example-host/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packages must follow the two-level layout and directory-equals-name rule", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-package-layout-"));
  try {
    for (const [dir, name] of [["packages/flat", "@actspace/flat"], ["packages/group/mismatch", "@actspace/other-name"]]) {
      await mkdir(join(root, dir, "src"), { recursive: true });
      await writeFile(join(root, dir, "package.json"), JSON.stringify({ name, private: true, type: "module", exports: { ".": "./dist/index.js" } }));
    }
    const result = spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, ACTSPACE_PACKAGE_BOUNDARY_ROOT: root },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /packages must sit exactly at packages\/<capability>\/<package>/);
    assert.match(result.stderr, /directory name must equal the package name/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dependencies listed in the pnpm catalog must be referenced as catalog:", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-package-catalog-"));
  try {
    await writeFile(join(root, "pnpm-workspace.yaml"), 'packages:\n  - packages/*/*\ncatalog:\n  "@types/node": ^24.0.3\n  typescript: ^5.8.3\n');
    const dir = join(root, "packages", "group", "pinned");
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({
      name: "@actspace/pinned",
      private: true,
      type: "module",
      exports: { ".": "./dist/index.js" },
      devDependencies: { "@types/node": "catalog:", typescript: "6.0.3", vitest: "^3.2.4" },
    }));
    const result = spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, ACTSPACE_PACKAGE_BOUNDARY_ROOT: root },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /devDependencies\.typescript must be "catalog:".*found 6\.0\.3/);
    assert.doesNotMatch(result.stderr, /@types\/node must be/);
    assert.doesNotMatch(result.stderr, /vitest/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("workspace cycles include development dependencies and report the full path", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-package-cycle-"));
  const run = () => spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], {
    encoding: "utf8", env: { ...process.env, ACTSPACE_PACKAGE_BOUNDARY_ROOT: root },
  });
  const writePackage = async (name, dependencies = {}, devDependencies = {}) => {
    const dir = join(root, "packages", "example", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({
      name: `@actspace/${name}`, private: true, type: "module", exports: { ".": "./dist/index.js" },
      dependencies, devDependencies,
    }));
  };
  try {
    await writePackage("a", { "@actspace/b": "workspace:*" });
    await writePackage("b", {}, { "@actspace/c": "workspace:*" });
    await writePackage("c");
    const acyclic = run();
    assert.equal(acyclic.status, 0, acyclic.stderr);
    assert.match(acyclic.stdout, /package boundary check passed/);
    await writePackage("c", { "@actspace/a": "workspace:*" });
    const mixed = run();
    assert.equal(mixed.status, 1);
    assert.match(mixed.stderr, /dependency cycle: @actspace\/a -> @actspace\/b -> @actspace\/c -> @actspace\/a/);
    await writePackage("a", {}, { "@actspace/b": "workspace:*" });
    await writePackage("c", {}, { "@actspace/a": "workspace:*" });
    const developmentOnly = run();
    assert.equal(developmentOnly.status, 1);
    assert.match(developmentOnly.stderr, /dependency cycle: @actspace\/a -> @actspace\/b -> @actspace\/c -> @actspace\/a/);
    await writePackage("c");
    const repaired = run();
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.match(repaired.stdout, /package boundary check passed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
