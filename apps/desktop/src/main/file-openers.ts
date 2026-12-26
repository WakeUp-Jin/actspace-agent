import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { FileOpeners } from "@actspace/shared";

/** 记忆按扩展名区分；没有扩展名返回 null，不记忆。 */
export function openerKey(path: string): string | null {
  return extname(path).slice(1).toLowerCase() || null;
}

/** 「打开方式」记忆，存在桌面端数据目录的 `file-openers.json`。文件读不到或损坏按没有记忆处理。 */
export class FileOpenerStore {
  private loaded: Promise<Map<string, { id: string; name: string }>> | undefined;
  private saving = Promise.resolve();
  constructor(private readonly root: string, private readonly onChange: (openers: FileOpeners) => void = () => {}) {}

  private get path() { return join(this.root, "file-openers.json"); }

  private load() {
    this.loaded ??= readFile(this.path, "utf8").then((text) => {
      const entries = Object.entries(JSON.parse(text) as Record<string, unknown>).filter((entry): entry is [string, { id: string; name: string }] => {
        const value = entry[1] as { id?: unknown; name?: unknown } | null;
        return typeof value?.id === "string" && typeof value.name === "string";
      });
      return new Map(entries);
    }).catch(() => new Map());
    return this.loaded;
  }

  async list(): Promise<FileOpeners> {
    return Object.fromEntries(await this.load());
  }

  async get(path: string) {
    const key = openerKey(path);
    return key ? (await this.load()).get(key) : undefined;
  }

  /** `app` 为 null 表示清掉记忆，重新跟随系统默认。 */
  async remember(path: string, app: { id: string; name: string } | null): Promise<void> {
    const key = openerKey(path);
    if (!key) return;
    const openers = await this.load();
    const current = openers.get(key);
    if (current?.id === app?.id && current?.name === app?.name) return;
    if (app) openers.set(key, { id: app.id, name: app.name });
    else openers.delete(key);
    const snapshot = Object.fromEntries(openers);
    this.saving = this.saving.catch(() => {}).then(async () => {
      await mkdir(this.root, { recursive: true });
      await writeFile(`${this.path}.tmp`, JSON.stringify(snapshot), { mode: 0o600 });
      await rename(`${this.path}.tmp`, this.path);
    });
    this.onChange(snapshot);
    await this.saving;
  }
}
