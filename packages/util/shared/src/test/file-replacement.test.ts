import { expect, it, vi } from "vitest";
import { replaceFileWithRetry, sameFileVersion } from "../file-replacement";

it("stops before another replacement if revalidation fails", async () => {
  const replace = vi.fn().mockRejectedValue({ code: "EBUSY" });
  const changed = { code: "EACCES" };
  const revalidate = vi.fn().mockRejectedValue(changed);
  await expect(replaceFileWithRetry("win32", async () => {}, replace, revalidate)).rejects.toBe(changed);
  expect(replace).toHaveBeenCalledOnce();
  expect(revalidate).toHaveBeenCalledOnce();
});

it("compares destination identity and metadata before a delayed save", () => {
  const original = { dev: 1, ino: 8, size: 10, mtimeMs: 2 };
  expect(sameFileVersion(original, { ...original })).toBe(true);
  for (const key of Object.keys(original)) {
    expect(sameFileVersion(original, { ...original, [key]: 42 })).toBe(false);
  }
});

it("retries only the Windows replacement while the destination is busy", async () => {
  const delay = vi.fn(async (_ms: number) => undefined);
  const replace = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce({ code: "EPERM" })
    .mockRejectedValueOnce({ code: "EBUSY" })
    .mockRejectedValueOnce({ code: "EACCES" })
    .mockResolvedValueOnce(undefined);
  await replaceFileWithRetry("win32", delay, replace);
  expect(delay.mock.calls).toEqual([[10], [20], [40]]);
  expect(replace).toHaveBeenCalledTimes(4);
});

it("returns the original error after a bounded wait for a persistent denial", async () => {
  const delay = vi.fn(async (_ms: number) => undefined);
  const error = Object.assign(new Error("in use"), { code: "EPERM" });
  const replace = vi.fn().mockRejectedValue(error);
  await expect(replaceFileWithRetry("win32", delay, replace)).rejects.toBe(error);
  expect(delay.mock.calls).toEqual([[10], [20], [40], [80], [160]]);
  expect(replace).toHaveBeenCalledTimes(6);
});

it.each([["linux", "EPERM"], ["darwin", "EBUSY"], ["win32", "ENOENT"], ["win32", "ENOSPC"]])(
  "immediately propagates %s %s",
  async (platform, code) => {
    const error = { code };
    const replace = vi.fn().mockRejectedValue(error);
    const delay = vi.fn(async (_ms: number) => undefined);
    await expect(replaceFileWithRetry(platform, delay, replace)).rejects.toBe(error);
    expect(delay).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledOnce();
  },
);
