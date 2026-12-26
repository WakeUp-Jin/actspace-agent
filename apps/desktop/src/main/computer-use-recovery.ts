import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  desktopPath, type ComputerUseResetResult, type ComputerUseResetScope, type ComputerUseSystemPermission,
  type ComputerUseSystemPermissions, type DesktopComputerUsePermissions,
} from "@actspace/shared";
import { deriveMacAppPath, isActspaceAppBundle } from "./local-update-service";

const bundleId = "com.actspace.desktop";
// Match the actual CGPreflight APIs. PostEvent is narrower than the full Accessibility grant.
const services = { accessibility: "PostEvent", screenRecording: "ScreenCapture" } as const;
const keys = ["accessibility", "screenRecording"] as const;
const exec = promisify(execFile);
async function runTool(file: string, args: string[]) {
  const { stderr } = await exec(file, args, { timeout: 5000, maxBuffer: 64 * 1024 });
  return stderr;
}

type Options = {
  desktopRoot: string;
  platform: NodeJS.Platform;
  executable: string;
  check(): Promise<ComputerUseSystemPermissions>;
  run?: typeof runTool;
};

export function createPermissionRecovery({ desktopRoot, platform, executable, check, run = runTool }: Options) {
  const app = deriveMacAppPath(executable);
  async function identity() {
    if (platform !== "darwin" || !app || !isActspaceAppBundle(app)) return;
    const output = await run("/usr/bin/codesign", ["-dv", "--verbose=4", app]).catch(() => "");
    if (!output.split("\n").includes("Identifier=" + bundleId) || !/^Signature=adhoc$/m.test(output)) return;
    return /^CDHash=([a-f0-9]{40})$/m.exec(output)?.[1];
  }

  // These optional hints are never used to authorize input, infer a grant or choose a reset target.
  let signature: Promise<string | undefined> | undefined;
  const directory = () => desktopPath(desktopRoot, "tmp", "computer-use-grants");
  const marker = (key: ComputerUseSystemPermission) => join(directory(), key);
  async function describe(access: ComputerUseSystemPermissions): Promise<DesktopComputerUsePermissions> {
    const result = { accessibility: access.accessibility, screenRecording: access.screenRecording };
    const hash = await (signature ??= identity());
    if (!hash) return result;
    let changed = false;
    for (const key of keys) {
      const previous = await readFile(marker(key), "utf8").catch(() => "");
      if (!result[key]) {
        if (/^[a-f0-9]{40}$/.test(previous) && previous !== hash) changed = true;
      } else if (previous !== hash) {
        try {
          await mkdir(directory(), { recursive: true });
          await writeFile(marker(key), hash);
        } catch { /* Missing history only affects the wording of the recovery hint. */ }
      }
    }
    if (result.accessibility && result.screenRecording) return result;
    return { ...result, recovery: changed ? "changed" : "adhoc" };
  }

  let resetting = false;
  async function reset(scope: ComputerUseResetScope): Promise<ComputerUseResetResult> {
    if (resetting) throw new Error("正在重置系统权限");
    resetting = true;
    try {
      const hash = await (signature ??= identity());
      if (!hash || hash !== await identity()) throw new Error("无法确认当前应用签名");
      const result: ComputerUseResetResult = { reset: [], failed: [] };
      for (const key of keys) {
        if (scope !== "both" && key !== scope) continue;
        try {
          // The user may have granted this permission while the dialog was open.
          if ((await check())[key] !== false) continue;
          await run("/usr/bin/tccutil", ["reset", services[key], bundleId]);
          result.reset.push(key);
          await rm(marker(key), { force: true }).catch(() => undefined);
        } catch {
          result.failed.push(key);
        }
      }
      return result;
    } finally {
      resetting = false;
    }
  }
  return { describe, reset };
}
