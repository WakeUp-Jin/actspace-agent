// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DESKTOP_LOG_MAX_BYTES, rotateLogIfOversized } from "../log-rotation";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function makeLog(bytes?: number, content = "x"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "actspace-log-rotation-"));
  dirs.push(dir);
  const path = join(dir, "desktop-v2.log");
  if (bytes !== undefined) await writeFile(path, content.repeat(bytes));
  return path;
}

describe("rotateLogIfOversized", () => {
  it("limit is 5 MB", () => {
    expect(DESKTOP_LOG_MAX_BYTES).toBe(5 * 1024 * 1024);
  });

  it("does nothing when the file does not exist", async () => {
    const path = await makeLog();
    expect(await rotateLogIfOversized(path)).toBe("missing");
    await expect(stat(`${path}.1`)).rejects.toThrow();
  });

  it("keeps a file below the limit", async () => {
    const path = await makeLog(DESKTOP_LOG_MAX_BYTES - 1);
    expect(await rotateLogIfOversized(path)).toBe("kept");
    expect((await stat(path)).size).toBe(DESKTOP_LOG_MAX_BYTES - 1);
    await expect(stat(`${path}.1`)).rejects.toThrow();
  });

  it("keeps a file exactly at the limit", async () => {
    const path = await makeLog(DESKTOP_LOG_MAX_BYTES);
    expect(await rotateLogIfOversized(path)).toBe("kept");
    await expect(stat(`${path}.1`)).rejects.toThrow();
  });

  it("renames a file above the limit to .1 and leaves no current file", async () => {
    const path = await makeLog(DESKTOP_LOG_MAX_BYTES + 1);
    expect(await rotateLogIfOversized(path)).toBe("rotated");
    await expect(stat(path)).rejects.toThrow();
    expect((await stat(`${path}.1`)).size).toBe(DESKTOP_LOG_MAX_BYTES + 1);
  });

  it("overwrites an existing .1 file", async () => {
    const path = await makeLog(20, "n");
    await writeFile(`${path}.1`, "old");
    expect(await rotateLogIfOversized(path, 10)).toBe("rotated");
    expect(await readFile(`${path}.1`, "utf8")).toBe("n".repeat(20));
  });

  it("does not throw when the rename fails", async () => {
    const path = await makeLog(20);
    // `<path>.1` is a non-empty directory, so the rename cannot replace it.
    const { mkdir } = await import("node:fs/promises");
    await mkdir(`${path}.1`);
    await writeFile(join(`${path}.1`, "keep"), "x");
    expect(await rotateLogIfOversized(path, 10)).toBe("failed");
    expect((await stat(path)).size).toBe(20);
  });
});
