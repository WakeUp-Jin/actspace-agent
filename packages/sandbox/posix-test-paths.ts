// Only the macOS/Linux fixture suites import this. Their virtual /work and /Users
// must not resolve to the test runner's drive, even when that drive has a Users folder.
vi.mock("node:path", async importOriginal => {
  const path = await importOriginal<typeof import("node:path")>();
  return process.platform === "win32" ? { ...path, ...path.posix, default: path.posix } : path;
});

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  if (process.platform !== "win32") return fs;
  return { ...fs, realpath: async (path: string) => path.startsWith("/") ? path : fs.realpath(path) };
});
