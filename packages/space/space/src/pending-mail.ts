import { randomUUID, createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { homePath, SpaceServiceError, type SpaceDeliverRequest } from "@actspace/shared";

type Letter = Extract<SpaceDeliverRequest, { kind: "agent" }>;
type Batch = { id: string; request: Letter; targets: string[]; posted: string[]; woken: string[] };

/** A multi-recipient message can span several local journals and peer outboxes.
 * Only unfinished batches retain the body. All operations run on the Space write queue. */
export class PendingMail {
  readonly items = new Map<string, Batch>();
  readonly #root: string;
  constructor(dataRoot: string, private spaceId: string) {
    this.#root = homePath(dataRoot, "spaces", spaceId, "pending-mail");
  }
  #path(id: string) {
    return join(this.#root, createHash("sha256").update(id).digest("hex") + ".json");
  }
  async open() {
    const names = await readdir(this.#root).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = join(this.#root, name);
      const batch: Batch = JSON.parse(await readFile(file, "utf8"));
      if (this.#path(batch.id) !== file || batch.request.spaceId !== this.spaceId || batch.request.kind !== "agent")
        throw new Error("Invalid pending Space letter");
      this.items.set(batch.id, batch);
    }
  }
  async #save(batch: Batch) {
    const path = this.#path(batch.id), tmp = path + "." + randomUUID();
    await writeFile(tmp, JSON.stringify(batch), { mode: 0o600 });
    await rename(tmp, path);
    this.items.set(batch.id, batch);
  }
  async begin(id: string, request: Letter, targets: string[]) {
    const old = this.items.get(id);
    if (old) {
      if (!isDeepStrictEqual(old.targets, targets) || !isDeepStrictEqual(old.request, request))
        throw new SpaceServiceError("CONFLICT", "Space letter recipients or content changed");
      return old;
    }
    await mkdir(this.#root, { recursive: true });
    const batch: Batch = { id, request, targets, posted: [], woken: [] };
    await this.#save(batch);
    return batch;
  }
  async mark(batch: Batch, step: "posted" | "woken", target: string) {
    batch[step].push(target);
    await this.#save(batch);
  }
  async finish(id: string) {
    await unlink(this.#path(id));
    this.items.delete(id);
  }
}
