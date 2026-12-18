import { describe, expect, it, vi } from "vitest";
import { FILESYSTEM_HOST_PORT_ID } from "@actspace/tool-runtime";
import { createNodeToolHostServices } from "../node-ports/tool-host-services.js";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { platformRipgrepPath, resolveNodeHostRipgrepPath } from "../node-ports/ripgrep-path.js";

it("finds executable platform optional dependencies from the installed main package with any scope", () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-platform-"));
  try {
    for (const arch of ["x64", "arm64"]) {
      const name = `@example/agent-cli-linux-${arch}`;
      const pkg = join(root, "node_modules", name);
      mkdirSync(join(pkg, "bin"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ optionalDependencies: { [name]: "1.0.0" } }));
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, exports: { "./bin/rg": "./bin/rg" } }));
      const binary = join(pkg, "bin/rg");
      writeFileSync(binary, "binary"); chmodSync(binary, 0o755);
      expect(platformRipgrepPath(join(root, "bin/actspace-agent"), "linux", arch)).toBe(realpathSync(binary));
      if (process.platform !== "win32") {
        chmodSync(binary, 0o644);
        expect(platformRipgrepPath(join(root, "bin/actspace-agent"), "linux", arch)).toBeUndefined();
      }
      rmSync(binary);
      expect(platformRipgrepPath(join(root, "bin/actspace-agent"), "linux", arch)).toBeUndefined();
    }
    expect(platformRipgrepPath(join(root, "bin/actspace-agent"), "darwin", "arm64")).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe("filesystem ripgrep grant", () => {
  it("finds the Windows portable CLI's sibling executable independently of cwd and PATH", () => {
    const root = mkdtempSync(join(tmpdir(), "搜索 组件 "));
    try {
      const entry = join(root, "service/dist/cli.js");
      const binary = join(root, "service/bin/rg.exe");
      mkdirSync(join(root, "service/bin"), { recursive: true });
      expect(resolveNodeHostRipgrepPath({}, entry, "win32", "x64")).toBeUndefined();
      writeFileSync(binary, "test");
      expect(resolveNodeHostRipgrepPath({}, entry, "win32", "x64")).toBe(binary);
      expect(resolveNodeHostRipgrepPath({ ACTSPACE_RG_PATH: "custom" }, entry, "win32", "x64")).toBe("custom");
      expect(resolveNodeHostRipgrepPath({}, entry, "darwin", "x64")).toBeUndefined();
      expect(resolveNodeHostRipgrepPath({}, join(root, "service/dist/index.js"), "win32", "x64")).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  });

  it("prefers an explicit environment path and leaves missing packages to PATH", () => {
    expect(resolveNodeHostRipgrepPath({ ACTSPACE_RG_PATH: "/custom/rg" }, "/missing/cli", "linux", "arm64")).toBe("/custom/rg");
    expect(resolveNodeHostRipgrepPath({}, "/missing/cli", "linux", "arm64")).toBeUndefined();
    vi.stubEnv("ACTSPACE_RG_PATH", "/custom/rg");
    try {
      const grant = createNodeToolHostServices({ workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", readArtifact: vi.fn() })[FILESYSTEM_HOST_PORT_ID];
      expect(grant.ripgrepPath).toBe("/custom/rg");
    } finally { vi.unstubAllEnvs(); }
  });
});
