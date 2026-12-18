import { describe, expect, it, vi } from "vitest";
import { replaceExecutable } from "../replace-executable.js";

describe("browser helper replacement after the help probe", () => {
  it.each(["EBUSY", "EPERM", "EACCES"])("retries a transient Windows %s on the same staged binary", async code => {
    const move = vi.fn().mockRejectedValueOnce({ code }).mockResolvedValue(undefined);
    await replaceExecutable("staged.exe", "abb.exe", "win32", move);
    expect(move.mock.calls).toEqual([["staged.exe", "abb.exe"], ["staged.exe", "abb.exe"]]);
  });

  it("surfaces a persistent lock after a bounded number of attempts", async () => {
    const error = Object.assign(new Error("locked"), { code: "EBUSY" });
    const move = vi.fn().mockRejectedValue(error);
    await expect(replaceExecutable("staged.exe", "abb.exe", "win32", move)).rejects.toBe(error);
    expect(move).toHaveBeenCalledTimes(6);
  });

  it.each([["darwin", "EBUSY"], ["linux", "EPERM"], ["win32", "ENOENT"]] as const)("fails immediately on %s with %s", async (platform, code) => {
    const move = vi.fn().mockRejectedValue({ code });
    await expect(replaceExecutable("staged", "abb", platform, move)).rejects.toMatchObject({ code });
    expect(move).toHaveBeenCalledOnce();
  });
});
