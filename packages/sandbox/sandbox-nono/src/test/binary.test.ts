import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { platformNonoPath } from "../binary.js";

it("finds executable platform optional dependencies from the installed main package with any scope", () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-platform-"));
  try {
    for (const arch of ["x64", "arm64"]) {
      const name = `@example/agent-cli-linux-${arch}`;
      const pkg = join(root, "node_modules", name);
      mkdirSync(join(pkg, "bin"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ optionalDependencies: { [name]: "1.0.0" } }));
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, exports: { "./bin/nono": "./bin/nono" } }));
      const binary = join(pkg, "bin/nono");
      writeFileSync(binary, "binary"); chmodSync(binary, 0o755);
      expect(platformNonoPath(join(root, "bin/actspace-agent"), "linux", arch)).toBe(realpathSync(binary));
      // Windows checks existence for X_OK and has no POSIX executable bit.
      if (process.platform !== "win32") {
        chmodSync(binary, 0o644);
        expect(platformNonoPath(join(root, "bin/actspace-agent"), "linux", arch)).toBeUndefined();
      }
      rmSync(binary);
      expect(platformNonoPath(join(root, "bin/actspace-agent"), "linux", arch)).toBeUndefined();
    }
    expect(platformNonoPath(join(root, "bin/actspace-agent"), "darwin", "arm64")).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
