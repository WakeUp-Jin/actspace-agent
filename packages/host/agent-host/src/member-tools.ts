import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  HOST_LIMITS,
  HostError,
  HostRequestError,
  isRecord,
  integerParam,
  stringParam,
  type MemberOperation,
  type PeerResponse,
} from "@actspace/shared/host-protocol";
import type { HostArtifacts } from "./artifacts.js";
import type { HostUploads } from "./uploads.js";
import { cleanupPlacement, recoverPlacement, placeReceivedFile, type Placement } from "./received.js";
import { SerialGate, writeDurableJson } from "./storage.js";

type FileReceipt = { path?: string; placing?: Placement; uploadId: string; name: string; sha256: string; size: number };
function parseReceipt(raw: string): FileReceipt {
  let row: FileReceipt;
  try { row = JSON.parse(raw); } catch { throw new HostError("CONFLICT", "Unable to confirm file delivery"); }
  if (!row || !Number.isSafeInteger(row.size) || row.size < 0
    || ![row.uploadId, row.name, row.sha256].every(value => typeof value === "string" && value.length > 0)
    || (row.path !== undefined && (typeof row.path !== "string" || !row.path))
    || (row.placing !== undefined && !isRecord(row.placing)))
    throw new HostError("CONFLICT", "Unable to confirm file delivery");
  return row;
}

function key({ binding: b, sessionId, callId, requestId }: MemberOperation) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        b.pairingId,
        b.ownerHostId,
        b.spaceId,
        b.memberId,
        b.hostId,
        b.agentId,
        sessionId,
        callId,
        requestId,
      ]),
    )
    .digest("hex");
}

/** A request can read only the snapshot offered by that tool invocation, and only while it's in flight. */
export class MemberFiles {
  readonly #gate = new SerialGate();
  readonly #offered = new Map<string, string>();
  constructor(
    private root: string,
    private uploads: HostUploads,
    private artifacts: HostArtifacts,
  ) {}
  async offer(operation: MemberOperation, send: () => Promise<PeerResponse>) {
    const payload = operation.payload;
    if (!isRecord(payload)) throw new HostRequestError("Missing file offer");
    const id = key(operation);
    this.#offered.set(id, stringParam(payload, "artifactId", 128));
    try {
      return await send();
    } finally {
      this.#offered.delete(id);
    }
  }
  async handle(operation: MemberOperation, workspaceRoot: string): Promise<PeerResponse> {
    const { payload, method, sessionId } = operation;
    if (!isRecord(payload)) throw new HostRequestError("Missing transfer metadata");
    const id = key(operation);
    if (method === "file.read") {
      const artifactId = this.#offered.get(id);
      if (!artifactId || !operation.callId) throw new HostError("FORBIDDEN", "No active offer");
      return this.artifacts.read(
        sessionId,
        artifactId,
        integerParam(payload, "offset", HOST_LIMITS.fileBytes),
        integerParam(payload, "length", HOST_LIMITS.chunkBytes),
      );
    }
    if (operation.callId) throw new HostError("FORBIDDEN", "Not an owner upload");
    const deviceId = "member-" + operation.binding.pairingId;
    const receipt = join(this.root, "member-files", id + ".json");
    return this.#gate.run(async (): Promise<PeerResponse> => {
      const previous = await readFile(receipt, "utf8").then(
        parseReceipt,
        (error) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (previous?.placing) {
        const { placing } = previous;
        const linked = await recoverPlacement(workspaceRoot, placing, previous);
        if (linked && !previous.path) {
          previous.path = placing.target;
          await writeDurableJson(receipt, previous);
        }
        if (!linked && placing.ready) {
          placing.ready = false;
          await writeDurableJson(receipt, previous);
        }
        await cleanupPlacement(placing);
        if (previous.path) {
          await this.uploads.take(deviceId, sessionId, previous.uploadId, async () => {}).catch(error => {
            if (!(error instanceof HostError && error.kind === "NOT_FOUND")) throw error;
          });
        }
        delete previous.placing;
        await writeDurableJson(receipt, previous);
      }
      if (method === "file.lookup") return previous?.path ? { path: previous.path, sha256: previous.sha256 } : null;
      if (method === "file.upload" && payload.op === "begin") {
        const name = stringParam(payload, "name", 255),
          size = integerParam(payload, "size", HOST_LIMITS.fileBytes),
          sha256 = stringParam(payload, "sha256", 64);
        if (name === "." || name === "..") throw new HostRequestError("Invalid upload name");
        if (previous) {
          if (previous.name !== name || previous.sha256 !== sha256 || previous.size !== size)
            throw new HostError("CONFLICT", "Different file");
          return previous.path ? { path: previous.path } : this.uploads.status(deviceId, sessionId, previous.uploadId);
        }
        const upload = await this.uploads.begin({ deviceId, sessionId, name, size, sha256 });
        await writeDurableJson(receipt, { uploadId: upload.id, name, size, sha256 });
        return upload;
      }
      if (!previous || stringParam(payload, "uploadId", 128) !== previous.uploadId)
        throw new HostError("FORBIDDEN", "Unknown transfer");
      if (previous.path) return { path: previous.path };
      if (method === "file.upload" && payload.op === "write")
        return this.uploads.write(
          deviceId,
          sessionId,
          previous.uploadId,
          integerParam(payload, "offset", HOST_LIMITS.fileBytes),
          stringParam(payload, "data", 350000),
          stringParam(payload, "sha256", 64),
        );
      if (method === "file.upload" && payload.op === "finish")
        return this.uploads.finish(deviceId, sessionId, previous.uploadId);
      if (method !== "file.place") throw new HostRequestError("Invalid upload operation");
      return this.uploads.take(deviceId, sessionId, previous.uploadId, async (source) => {
        const path = await placeReceivedFile({
          workspaceRoot,
          spaceName: stringParam(payload, "spaceName", 256),
          name: previous.name,
          source,
          prepare: async placing => {
            previous.placing = placing;
            await writeDurableJson(receipt, previous);
          },
          commit: path => writeDurableJson(receipt, { ...previous, path }),
        });
        delete previous.placing;
        await writeDurableJson(receipt, { ...previous, path });
        return { path };
      });
    });
  }
}

type Transport = { online(pairingId: string): boolean; send(operation: MemberOperation): Promise<PeerResponse> };
export function createSpaceRemoteHostPort({
  memberFiles: files,
  artifacts,
}: {
  memberFiles: MemberFiles;
  artifacts: HostArtifacts;
}) {
  let transport: Transport | undefined;
  return Object.freeze({
    bind(value: Transport) {
      transport = value;
      return () => {
        if (transport === value) transport = undefined;
      };
    },
    handle: (operation: MemberOperation, root: string) => files.handle(operation, root),
    online: (pairingId: string) => transport?.online(pairingId) === true,
    call: async (op: MemberOperation) => {
      const active = transport;
      if (!active) throw new HostError("MISSING_CAPABILITY", "Missing member transport");
      if (op.method !== "file.send") return active.send(op);
      try {
        return await files.offer(op, () => active.send(op));
      } catch (error) {
        if (!isRecord(op.payload) || typeof op.payload.sha256 !== "string") throw error;
        const receipt = await active.send({ ...op, method: "file.lookup", payload: {} }).catch(() => undefined);
        if (isRecord(receipt) && "sha256" in receipt && receipt.sha256 === op.payload.sha256) return receipt;
        if (receipt === undefined) throw new Error("文件交付结果未知，交付编号 " + op.requestId);
        throw error;
      }
    },
    snapshot: (request: { sessionId: string; workspaceRoot: string; path: string }) =>
      artifacts.reference(request.sessionId, request.workspaceRoot, request.path),
  });
}
