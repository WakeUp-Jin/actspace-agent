// 开发版目录隔离（docs/design-docs/core-directory-layout.md 第 9 节）。
// 只做路径计算和第一次复制，不读环境以外的真实位置：homeDir、realHome 都由调用方传入。

import { chmod, copyFile, mkdir, stat } from "node:fs/promises";
import { join, posix, resolve, win32 } from "node:path";

const HOME_ENV = "ACTSPACE_HOME";
const DESKTOP_DATA_ENV = "ACTSPACE_DESKTOP_DATA_DIR";
const DEV_HOME_NAME = ".actspace-dev";
const DEV_DESKTOP_NAME = "ActSpace Dev";
const SEED_FILES = ["settings.json", "secrets.json", "workspaces.json"];

function nonBlank(value) {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** 返回开发版要用的两个目录。env 里已有的非空白值优先。 */
export function resolveDevDirectories({ env = {}, homeDir, platform }) {
  const path = platform === "win32" ? win32 : posix;
  const home = nonBlank(env[HOME_ENV]) ?? path.join(homeDir, DEV_HOME_NAME);

  let desktopData = nonBlank(env[DESKTOP_DATA_ENV]);
  if (desktopData === undefined) {
    if (platform === "darwin") {
      desktopData = path.join(homeDir, "Library", "Application Support", DEV_DESKTOP_NAME);
    } else if (platform === "win32") {
      desktopData = path.join(nonBlank(env.APPDATA) ?? path.join(homeDir, "AppData", "Roaming"), DEV_DESKTOP_NAME);
    } else {
      desktopData = path.join(nonBlank(env.XDG_DATA_HOME) ?? path.join(homeDir, ".local", "share"), DEV_DESKTOP_NAME);
    }
  }
  return { home, desktopData };
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

/** 开发主目录里没有 settings.json 时，从正式主目录复制三份文件。返回复制了哪些文件名。 */
export async function seedDevHome({ devHome, realHome }) {
  if (resolve(devHome) === resolve(realHome)) return [];
  if (await exists(join(devHome, "settings.json"))) return [];

  await mkdir(devHome, { recursive: true, mode: 0o700 });
  // settings.json 最后复制：它是"已经初始化过"的标志，中途失败时下次启动会重新复制。
  const copied = new Set();
  for (const name of [...SEED_FILES.filter((entry) => entry !== "settings.json"), "settings.json"]) {
    const source = join(realHome, name);
    if (!(await exists(source))) continue;
    const target = join(devHome, name);
    await copyFile(source, target);
    if (name === "secrets.json") await chmod(target, 0o600);
    copied.add(name);
  }
  return SEED_FILES.filter((name) => copied.has(name));
}
