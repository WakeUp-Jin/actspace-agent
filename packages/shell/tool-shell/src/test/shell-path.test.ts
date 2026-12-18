import { expect, it } from "vitest";
import { shellPath } from "../shell-path.js";

it("keeps native login shells on macOS and Linux", () => {
  expect(shellPath("darwin", {})).toBe("/bin/zsh");
  expect(shellPath("linux", {})).toBe("/bin/bash");
});

it("finds Git Bash from Git for Windows on a non-system drive and ignores WSL", () => {
  const files = new Set(["C:\\Windows\\System32\\bash.exe", "D:\\Dev Tools\\Git\\cmd\\git.exe", "D:\\Dev Tools\\Git\\bin\\bash.exe"]);
  const exists = (path: unknown) => files.has(String(path));
  const resolveBash = (path: string) => exists(path) ? path : undefined;
  expect(shellPath("win32", { Path: 'C:\\Windows\\System32;"D:\\Dev Tools\\Git\\cmd"' }, exists, resolveBash)).toBe("D:\\Dev Tools\\Git\\bin\\bash.exe");
  expect(shellPath("win32", { PATH: "C:\\Windows\\System32" }, exists, resolveBash)).toBeUndefined();
  expect(shellPath("win32", { ProgramFiles: "relative" }, exists, path => path)).toBeUndefined();
});
