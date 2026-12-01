import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveDevDirectories, seedDevHome } from "../dev-home.mjs";

async function withTempRoot(callback) {
  const root = await mkdtemp(join(tmpdir(), "actspace-dev-home-test-"));
  try {
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("defaults point at the dev home and the dev desktop directory on each platform", () => {
  assert.deepEqual(resolveDevDirectories({ env: {}, homeDir: "/Users/a", platform: "darwin" }), {
    home: "/Users/a/.actspace-dev",
    desktopData: "/Users/a/Library/Application Support/ActSpace Dev",
  });
  assert.deepEqual(resolveDevDirectories({ env: {}, homeDir: "/home/a", platform: "linux" }), {
    home: "/home/a/.actspace-dev",
    desktopData: "/home/a/.local/share/ActSpace Dev",
  });
  assert.equal(
    resolveDevDirectories({ env: { XDG_DATA_HOME: "/xdg" }, homeDir: "/home/a", platform: "linux" }).desktopData,
    "/xdg/ActSpace Dev",
  );
  assert.deepEqual(resolveDevDirectories({ env: {}, homeDir: "C:\\Users\\a", platform: "win32" }), {
    home: "C:\\Users\\a\\.actspace-dev",
    desktopData: "C:\\Users\\a\\AppData\\Roaming\\ActSpace Dev",
  });
  assert.equal(
    resolveDevDirectories({ env: { APPDATA: "D:\\Roaming" }, homeDir: "C:\\Users\\a", platform: "win32" }).desktopData,
    "D:\\Roaming\\ActSpace Dev",
  );
});

test("values already in env are kept", () => {
  const result = resolveDevDirectories({
    env: { ACTSPACE_HOME: "/Users/a/.actspace", ACTSPACE_DESKTOP_DATA_DIR: "/tmp/desktop" },
    homeDir: "/Users/a",
    platform: "darwin",
  });
  assert.deepEqual(result, { home: "/Users/a/.actspace", desktopData: "/tmp/desktop" });
});

test("blank env values are treated as unset", () => {
  const result = resolveDevDirectories({
    env: { ACTSPACE_HOME: "   ", ACTSPACE_DESKTOP_DATA_DIR: "" },
    homeDir: "/Users/a",
    platform: "darwin",
  });
  assert.deepEqual(result, {
    home: "/Users/a/.actspace-dev",
    desktopData: "/Users/a/Library/Application Support/ActSpace Dev",
  });
});

test("first use copies settings, secrets and workspaces only", async () => {
  await withTempRoot(async (root) => {
    const realHome = join(root, "real");
    const devHome = join(root, "dev");
    await mkdir(join(realHome, "sessions", "s1"), { recursive: true });
    await writeFile(join(realHome, "settings.json"), '{"a":1}');
    await writeFile(join(realHome, "secrets.json"), '{"k":"v"}', { mode: 0o644 });
    await writeFile(join(realHome, "workspaces.json"), "[]");
    await writeFile(join(realHome, "AGENTS.md"), "rules");
    await writeFile(join(realHome, "sessions", "s1", "journal.jsonl"), "x");

    const copied = await seedDevHome({ devHome, realHome });

    assert.deepEqual(copied, ["settings.json", "secrets.json", "workspaces.json"]);
    assert.deepEqual((await readdir(devHome)).sort(), ["secrets.json", "settings.json", "workspaces.json"]);
    assert.equal(await readFile(join(devHome, "settings.json"), "utf8"), '{"a":1}');
    assert.equal(await readFile(join(devHome, "workspaces.json"), "utf8"), "[]");
  });
});

test("secrets.json is 0600 and the dev home is 0700", { skip: process.platform === "win32" }, async () => {
  await withTempRoot(async (root) => {
    const realHome = join(root, "real");
    const devHome = join(root, "dev");
    await mkdir(realHome, { recursive: true });
    await writeFile(join(realHome, "secrets.json"), "{}", { mode: 0o644 });

    await seedDevHome({ devHome, realHome });

    assert.equal((await stat(join(devHome, "secrets.json"))).mode & 0o777, 0o600);
    assert.equal((await stat(devHome)).mode & 0o777, 0o700);
  });
});

test("an existing settings.json in the dev home means nothing is copied", async () => {
  await withTempRoot(async (root) => {
    const realHome = join(root, "real");
    const devHome = join(root, "dev");
    await mkdir(realHome, { recursive: true });
    await mkdir(devHome, { recursive: true });
    await writeFile(join(realHome, "settings.json"), "real");
    await writeFile(join(realHome, "secrets.json"), "real-secret");
    await writeFile(join(devHome, "settings.json"), "dev");

    const copied = await seedDevHome({ devHome, realHome });

    assert.deepEqual(copied, []);
    assert.equal(await readFile(join(devHome, "settings.json"), "utf8"), "dev");
    assert.deepEqual((await readdir(devHome)).sort(), ["settings.json"]);
  });
});

test("a real home with none of the files is not an error", async () => {
  await withTempRoot(async (root) => {
    const realHome = join(root, "missing-real");
    const devHome = join(root, "dev");

    const copied = await seedDevHome({ devHome, realHome });

    assert.deepEqual(copied, []);
    assert.deepEqual(await readdir(devHome), []);
  });
});

test("nothing happens when the dev home is the real home", async () => {
  await withTempRoot(async (root) => {
    const home = join(root, "same");
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "secrets.json"), "{}", { mode: 0o644 });

    const copied = await seedDevHome({ devHome: home, realHome: home });

    assert.deepEqual(copied, []);
    assert.equal((await stat(join(home, "secrets.json"))).mode & 0o777, 0o644);
    assert.deepEqual((await readdir(home)).sort(), ["secrets.json"]);
  });
});
