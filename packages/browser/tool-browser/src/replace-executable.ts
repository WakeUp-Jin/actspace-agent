import { rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

// Windows may keep the just-probed executable mapped briefly after child.close.
// Retry the atomic replacement itself. Never remove the last working binary.
export async function replaceExecutable(source: string, destination: string, platform = process.platform, move = rename): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await move(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (platform !== "win32" || attempt >= 5 || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) throw error;
      await delay(40 * 2 ** attempt);
    }
  }
}
