import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  applyEvolutionSettingsPatch,
  homePath,
  normalizeEvolutionSettings,
  type HarnessEvolutionSettings,
  type HarnessEvolutionSettingsPatch,
} from "@actspace/shared";

/** `<dataRoot>/harness/evolution/settings.json`. 类型、默认值和校验在 `@actspace/shared`（`harness-evolution-settings.ts`），这里只做读写。 */
export function evolutionSettingsFile(dataRoot: string): string {
  return homePath(dataRoot, "harnessEvolutionSettings");
}

/** 读设置：文件不存在、读不出来或内容不合法时一律用默认值，从不抛错。字段缺失或不合法的地方逐项回到默认值。 */
export async function readEvolutionSettings(dataRoot: string): Promise<HarnessEvolutionSettings> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(evolutionSettingsFile(dataRoot), "utf8"));
  } catch {
    raw = undefined;
  }
  return normalizeEvolutionSettings(raw);
}

/** 原子写（临时文件加 rename）。写的是完整设置，调用方要先合并；多数调用方应该用 `updateEvolutionSettings`。 */
export async function writeEvolutionSettings(dataRoot: string, settings: HarnessEvolutionSettings): Promise<void> {
  const file = evolutionSettingsFile(dataRoot);
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`);
  await rename(temp, file);
}

/** 读、合并、写，返回写入后的完整设置。patch 不合法时抛 `Error`，不写文件。同一进程里的调用排队，避免互相覆盖。 */
export function updateEvolutionSettings(dataRoot: string, patch: HarnessEvolutionSettingsPatch): Promise<HarnessEvolutionSettings> {
  const next = queue.then(async () => {
    const merged = applyEvolutionSettingsPatch(await readEvolutionSettings(dataRoot), patch);
    await writeEvolutionSettings(dataRoot, merged);
    return merged;
  });
  queue = next.then(() => undefined, () => undefined);
  return next;
}

let queue: Promise<void> = Promise.resolve();
