import { open } from "node:fs/promises";

export async function syncDirectory(path: string): Promise<void> {
  // Windows cannot flush a directory handle. Never suppress file sync errors.
  if (process.platform === "win32") return;
  await syncPath(path, "r");
}

export async function syncBackup(path: string): Promise<void> {
  // FlushFileBuffers requires write access to the copied file.
  await syncPath(path, process.platform === "win32" ? "r+" : "r");
}

async function syncPath(path: string, flags: string): Promise<void> {
  const handle = await open(path, flags);
  try { await handle.sync(); } finally { await handle.close(); }
}
