/**
 * Windows can reject a same-directory file replacement while another process
 * still has the destination open. Retry only that final rename. Never remove
 * the destination or repeat the operations that produced the temporary file.
 * Keep the filesystem adapter at the call site so shared stays browser-safe.
 */
export async function replaceFileWithRetry(
  platform: string,
  delay: (ms: number) => Promise<void>,
  replace: () => Promise<void>,
  revalidate?: () => Promise<void>,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await replace();
      return;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (platform !== "win32" || attempt >= 5 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
      await delay(10 * 2 ** attempt);
      // Never retry a failed scope or version check, even if it reports EACCES.
      await revalidate?.();
    }
  }
}

type FileVersion = { dev: number; ino: number; mtimeMs: number; size: number };

/** Compare the metadata already read by the writer before retrying a delayed save. */
export function sameFileVersion(before: FileVersion, current: FileVersion): boolean {
  return before.dev === current.dev && before.ino === current.ino
    && before.mtimeMs === current.mtimeMs && before.size === current.size;
}
