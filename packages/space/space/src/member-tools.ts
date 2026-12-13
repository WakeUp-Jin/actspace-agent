import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PeerCalls } from "@actspace/connections";
import { createSpaceOperations } from "@actspace/tool-space";
import { SpaceServiceError, type SpaceBoardService } from "@actspace/shared";
import {
  HOST_LIMITS,
  HostError,
  type MemberOperation,
  type MemberBinding,
  type PeerResponse,
} from "@actspace/shared/host-protocol";
import { isRuntimeJsonValue, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { SpaceManager } from "./service.js";

export interface MemberFilePort {
  bind(transport: { online(pairingId: string): boolean; send(op: MemberOperation): Promise<PeerResponse> }): () => void;
  handle(op: MemberOperation, workspace: string): Promise<PeerResponse>;
}
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
function object(value: unknown): value is Record<string, RuntimeJsonValue> {
  return !!value && typeof value === "object" && !Array.isArray(value) && isRuntimeJsonValue(value);
}
function pathOf(value: unknown) {
  return object(value) && typeof value.path === "string" ? value.path : undefined;
}
function corrupt(): never {
  throw new HostError("CONFLICT", "Invalid member file transfer");
}

async function* readOffer(calls: PeerCalls, op: MemberOperation, size: number) {
  for (let offset = 0; offset < size; ) {
    const length = Math.min(size - offset, HOST_LIMITS.chunkBytes);
    const chunk: unknown = await calls.send({ ...op, method: "file.read", payload: { offset, length } });
    if (!object(chunk) || chunk.size !== size || typeof chunk.data !== "string") corrupt();
    const data = Buffer.from(chunk.data, "base64");
    if (data.byteLength !== length || hash(data) !== chunk.sha256) corrupt();
    yield data;
    offset += length;
  }
}

export function memberTools(
  service: SpaceManager,
  board: SpaceBoardService,
  calls: PeerCalls,
  localHostId: string,
  files: MemberFilePort,
  inspect: (id: string) => Promise<{ workspaceRoot?: string | null; space?: { binding?: MemberBinding } }>,
) {
  return async (op: MemberOperation): Promise<PeerResponse> => {
    const { binding, requestId, payload, sessionId, method } = op;
    if (!object(payload)) corrupt();
    if (localHostId !== binding.ownerHostId) {
      const snapshot = await inspect(sessionId);
      if (!snapshot.workspaceRoot || !isDeepStrictEqual(snapshot.space?.binding, binding))
        throw new HostError("FORBIDDEN", "Not a bound worker");
      return files.handle(op, snapshot.workspaceRoot);
    }
    const info = service.remoteContext(binding);
    if (!info || !op.callId) throw new HostError("FORBIDDEN", "Not a Space member");
    const deliveryId = hash(JSON.stringify([binding.pairingId, binding.memberId, sessionId, op.callId, requestId]));
    if (method === "file.lookup") return service.receivedFile(binding, deliveryId);
    if (method === "file.send") {
      const { name, size, sha256 } = payload;
      if (typeof name !== "string" || typeof size !== "number" || typeof sha256 !== "string") corrupt();
      return service.receiveServerFile({
        binding,
        callId: op.callId,
        sessionId,
        deliveryId,
        name,
        size,
        sha256,
        chunks: readOffer(calls, op, size),
      });
    }
    const operations = createSpaceOperations({
      board,
      spaces: {
        sessionContext: () => info,
        deliver: (request) => service.deliver(request, "peer-" + deliveryId),
      },
    });
    const tool =
      method === "member.message"
        ? "message_agents"
        : method === "board.read"
          ? "board_read"
          : method === "board.update"
            ? "board_update"
            : corrupt();
    const result = await operations.run(tool, payload, sessionId).catch((error) => {
      if (error instanceof SpaceServiceError) throw new HostError("CONFLICT", error.message);
      throw error;
    });
    if (method === "member.message") return { requestId };
    if (!isRuntimeJsonValue(result)) throw new HostError("CONFLICT", "Invalid Space response");
    return result;
  };
}

/** First-file and first-message share the binding's single session allocation. */
export async function sendMemberFile(
  calls: PeerCalls,
  binding: MemberBinding,
  spaceName: string,
  path: string,
  size: number,
  requestId: string = randomUUID(),
) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== size || size > HOST_LIMITS.fileBytes) corrupt();
    bytes = await file.readFile();
    if (bytes.length !== size) corrupt();
  } finally {
    await file.close();
  }
  const { sessionId } = await calls.ensure(binding);
  if (!sessionId) corrupt();
  const send = (method: MemberOperation["method"], payload: RuntimeJsonValue) =>
    calls.send({ binding, sessionId, requestId, method, payload });
  const sha256 = hash(bytes);
  try {
    const begin: unknown = await send("file.upload", { op: "begin", name: basename(path), size, sha256 });
    const previous = pathOf(begin);
    if (previous) return previous;
    if (
      !object(begin) ||
      typeof begin.id !== "string" ||
      typeof begin.offset !== "number" ||
      !Number.isSafeInteger(begin.offset) ||
      begin.offset < 0 ||
      begin.offset > size
    )
      corrupt();
    const uploadId = begin.id;
    if (!begin.complete) {
      for (let offset = begin.offset; offset < size; offset += HOST_LIMITS.chunkBytes) {
        const chunk = bytes.subarray(offset, offset + HOST_LIMITS.chunkBytes);
        await send("file.upload", {
          op: "write",
          uploadId,
          offset,
          data: chunk.toString("base64"),
          sha256: hash(chunk),
        });
      }
      await send("file.upload", { op: "finish", uploadId });
    }
    return pathOf(await send("file.place", { uploadId, spaceName })) ?? corrupt();
  } catch (error) {
    const receipt: unknown = await send("file.lookup", {}).catch(() => undefined);
    if (receipt === undefined) throw new Error("文件交付结果未知，交付编号 " + requestId);
    const placed = pathOf(receipt);
    if (placed && object(receipt) && receipt.sha256 === sha256) return placed;
    throw error;
  }
}
