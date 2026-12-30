import { spawn } from "node:child_process";
import { platform, release } from "node:os";
import { isAbsolute } from "node:path";
import {
  COMPUTER_USE_LIMITS,
  ComputerUseProviderError,
  isComputerUseMode,
  type ComputerUseApplication,
  type ComputerUseGeometry,
  type ComputerUseProvider,
  type ComputerUseProviderEvent,
  type ComputerUseSystemPermission,
  type ComputerUseSystemPermissions,
  type ComputerUseTarget,
  validateComputerUseMapping,
} from "@actspace/computer-use";
import { Connection, type Reply } from "./connection.js";

// SCContentFilter.includedWindows was introduced in macOS 15.2 (Darwin 24.2).
function supported(): boolean {
  const [major, minor] = release().split(".").map(Number);
  return platform() === "darwin" && (major > 24 || (major === 24 && minor >= 2));
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const validWindow = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{128}$/.test(id);
const label = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && value === value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const record = (value: unknown): value is Reply => !!value && typeof value === "object" && !Array.isArray(value);

function applicationReply(value: unknown): ComputerUseApplication {
  if (
    !record(value) || !validId(value.id) || !label(value.name, 128) || !value.name ||
    !Array.isArray(value.windows) || value.windows.length > 32 ||
    (value.windows.length ? value.needsOpen !== undefined : value.needsOpen !== true)
  ) throw new ComputerUseProviderError("disconnected");
  const seen = new Set<string>();
  const windows = value.windows.map((item: unknown) => {
    if (!record(item) || !validWindow(item.id) || seen.has(item.id) || !label(item.title, 256)) {
      throw new ComputerUseProviderError("disconnected");
    }
    seen.add(item.id);
    return { id: item.id, title: item.title };
  });
  return { id: value.id, name: value.name, windows, ...(!windows.length ? { needsOpen: true as const } : {}) };
}

// Probe processes share the control helper's executable and TCC identity but never hold its desktop lease.
function launch(helperPath: string, onEvent: (event: ComputerUseProviderEvent) => void, onResume?: () => void): Connection {
  if (!supported()) throw new ComputerUseProviderError("unsupported");
  if (!isAbsolute(helperPath)) throw new ComputerUseProviderError("disconnected");
  try {
    return new Connection(spawn(helperPath, [], { stdio: "pipe", cwd: "/", env: {} }), onEvent, onResume);
  } catch {
    throw new ComputerUseProviderError("disconnected");
  }
}

export function createMacOSComputerUseProvider({
  helperPath, visualCursor,
}: { helperPath: string; visualCursor?: () => boolean }): ComputerUseProvider {
  async function probe(op: "permissions" | "resolve" | "open", args: Reply, signal: AbortSignal): Promise<Reply> {
    if (signal.aborted) throw new ComputerUseProviderError("cancelled");
    const connection = launch(helperPath, () => undefined);
    try {
      return await connection.request(op, args, signal, args.request ? 120_000 : 15_000);
    } catch (error) {
      throw ComputerUseProviderError.from(error) ?? new ComputerUseProviderError("disconnected");
    } finally {
      await connection.close();
    }
  }

  let guide: {
    request: ComputerUseSystemPermission;
    result: Promise<ComputerUseSystemPermissions>;
    finish: (status: ComputerUseSystemPermissions) => void;
  } | undefined;

  async function readPermissions(request: ComputerUseSystemPermission | undefined, signal: AbortSignal) {
    const { accessibility, screenRecording } = await probe("permissions", { request }, signal);
    if (typeof accessibility !== "boolean" || typeof screenRecording !== "boolean") {
      throw new ComputerUseProviderError("disconnected");
    }
    return { accessibility, screenRecording };
  }

  return {
    async permissions(request) {
      if (request !== undefined && request !== "accessibility" && request !== "screenRecording") {
        throw new ComputerUseProviderError("invalid_action");
      }
      const controller = new AbortController();
      if (!request) {
        // A focus check uses a fresh process. Its grant can retire an older
        // guide even if that process still sees the previous permission state.
        const pending = guide;
        const status = await readPermissions(undefined, controller.signal);
        if (pending && pending === guide && status[pending.request]) pending.finish(status);
        return status;
      }
      if (guide) {
        if (guide.request !== request) throw new ComputerUseProviderError("busy");
        return guide.result;
      }
      let verified: ComputerUseSystemPermissions | undefined;
      const result = readPermissions(request, controller.signal).then(
        status => verified ?? status,
        error => {
          if (verified) return verified;
          throw error;
        },
      ).finally(() => { guide = undefined; });
      guide = {
        request, result,
        finish(status) {
          verified = status;
          controller.abort();
        },
      };
      return result;
    },
    async resolveApplication(application, signal) {
      if (!label(application, 128) || !application) throw new ComputerUseProviderError("invalid_action");
      const reply = await probe("resolve", { application }, signal);
      if (signal.aborted) throw new ComputerUseProviderError("cancelled");
      return applicationReply(reply.application);
    },
    async openApplication(application, applicationId, signal, bringToFront) {
      if (!label(application, 128) || !application || !validId(applicationId)) throw new ComputerUseProviderError("invalid_action");
      const reply = await probe("open", { application, applicationId, ...(bringToFront ? { bringToFront } : {}) }, signal);
      const app = applicationReply(reply.application);
      if (app.id !== applicationId || app.needsOpen) throw new ComputerUseProviderError("target_lost");
      return app;
    },
    async select({ signal, onEvent, onResume, mode, target, bringToFront, sessionFeedback }): Promise<ComputerUseTarget> {
      if (signal.aborted) throw new ComputerUseProviderError("cancelled");
      if (!isComputerUseMode(mode)) throw new ComputerUseProviderError("invalid_action", "not_sent");
      if ((bringToFront && !target) || (sessionFeedback && mode !== "background"))
        throw new ComputerUseProviderError("invalid_action", "not_sent");
      if (target !== undefined &&
          (mode !== "background" || !validId(target?.applicationId) || !validWindow(target?.windowId))) {
        throw new ComputerUseProviderError("invalid_action", "not_sent");
      }
      const binding = target && { applicationId: target.applicationId, windowId: target.windowId };
      const connection = launch(helperPath, onEvent, onResume);

      const close = () => {
        signal.removeEventListener("abort", abort);
        return connection.close();
      };
      const abort = () => {
        void close();
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        // A distinct operation prevents helpers predating app approvals from opening a picker.
        const { identity, title, mode: confirmed, target: ack, interactive, overlayFeedback, sessionApproval } = await connection.request(
          binding ? "bind" : "select", { mode, target: binding, visualCursor: visualCursor?.() ?? true, bringToFront, sessionFeedback },
          signal, binding ? 15_000 : 120_000,
        );
        if (binding && (!record(ack) || ack.applicationId !== binding.applicationId || ack.windowId !== binding.windowId)) {
          throw new ComputerUseProviderError("target_lost", "not_sent");
        }
        // An older helper may ignore unknown fields and send global foreground input.
        if (confirmed !== mode) {
          throw new ComputerUseProviderError(mode === "background" ? "background_unavailable" : "disconnected", "not_sent");
        }
        if (typeof identity !== "string" || !identity || identity.length > 128 || typeof title !== "string" ||
            (binding && (!title || !label(title, 128)))) {
          throw new ComputerUseProviderError("disconnected");
        }
        return {
          identity,
          mode,
          title: title.replace(/\p{Cc}/gu, " ").slice(0, 512),
          suspend: reason => connection.hideCursor(interactive === true && mode === "background" &&
            (reason === "paused" || reason === "target_in_use")),
          ...(interactive === true && mode === "background" ? {
            resume: () => connection.resume(),
            async present({ signal, expected, kind, point }: Parameters<NonNullable<ComputerUseTarget["present"]>>[0]) {
              const reply = await connection.request("present", { expected, action: { action: kind, ...point } }, signal, 70_000);
              if (reply.delivery !== "not_sent") throw new ComputerUseProviderError("disconnected");
            },
          } : {}),
          ...(interactive === true && overlayFeedback === true && mode === "background" ? {
            async feedback({ signal, expected, feedback }: Parameters<NonNullable<ComputerUseTarget["feedback"]>>[0]) {
              const reply = await connection.request("feedback", { expected, feedback }, signal, 5_000);
              if (reply.delivery !== "not_sent") throw new ComputerUseProviderError("disconnected");
            },
          } : {}),
          // Never send a legacy direct command to a helper that would ask on the target.
          ...(interactive === true && sessionApproval === true && mode === "background" ? {
            async prepareDirect({ signal, expected, action }: Parameters<ComputerUseTarget["send"]>[0]) {
              const { ticket, canGuide, delivery } = await connection.request("prepareDirect", { expected, action }, signal, 10_000);
              if (delivery !== "not_sent" || typeof ticket !== "string" || !ticket || ticket.length > 64 ||
                  typeof canGuide !== "boolean" || (canGuide && action.action !== "click")) {
                throw new ComputerUseProviderError("disconnected", "not_sent");
              }
              let used = false;
              return { canGuide, async commit(choice: "direct-once" | "guide") {
                if (used || (choice !== "direct-once" && !(choice === "guide" && canGuide)))
                  throw new ComputerUseProviderError("forbidden", "not_sent");
                used = true;
                const reply = await connection.request("direct", { expected, action, ticket, choice }, signal, 70_000);
                if (choice === "guide" ? reply.delivery !== "not_sent" || reply.guided !== true : reply.delivery !== "sent")
                  throw new ComputerUseProviderError("disconnected");
              } };
            },
          } : {}),
          close,
          async capture({ expected, signal, waitForForegroundMs, caption, activity }) {
            if (
              (caption !== undefined && (!expected || !caption || !label(caption, COMPUTER_USE_LIMITS.captionLength))) ||
              !Number.isInteger(waitForForegroundMs) ||
              (mode === "background" && waitForForegroundMs !== 0) ||
              waitForForegroundMs < 0 ||
              waitForForegroundMs > COMPUTER_USE_LIMITS.handoffMs
            ) {
              throw new ComputerUseProviderError("invalid_action", "not_sent");
            }
            const frame = await connection.request(
              "capture",
              { expected, waitForForegroundMs, caption, activity },
              signal,
              15_000 + waitForForegroundMs,
            );
            if (frame.identity !== identity) throw new ComputerUseProviderError("target_lost");
            if (frame.wholeWindow !== true) throw new ComputerUseProviderError("invalid_geometry");
            const { geometry, width, height, png, visual, occluded, overlayHidden } = frame;
            if (overlayHidden !== undefined && (overlayHidden !== true || occluded !== undefined ||
                !sessionFeedback || interactive !== true || mode !== "background")) {
              throw new ComputerUseProviderError("capture_failed");
            }
            if (occluded !== undefined && (occluded !== true || mode !== "background")) {
              throw new ComputerUseProviderError("capture_failed");
            }
            if (visual !== undefined && visual !== "unchanged" && visual !== "settled" && visual !== "changing") {
              throw new ComputerUseProviderError("capture_failed");
            }
            if (
              !geometry ||
              typeof geometry !== "object" ||
              typeof width !== "number" ||
              typeof height !== "number" ||
              typeof png !== "string" ||
              !png.startsWith("iVBORw0KGgo") ||
              png.length > Math.ceil(COMPUTER_USE_LIMITS.imageBytes / 3) * 4
            ) {
              throw new ComputerUseProviderError("capture_failed");
            }
            const mapping = { geometry: geometry as ComputerUseGeometry, width, height, wholeWindow: true as const };
            validateComputerUseMapping(mapping);
            const bytes = Buffer.from(png, "base64");
            if (bytes.length > COMPUTER_USE_LIMITS.imageBytes) throw new ComputerUseProviderError("image_limit");
            return { ...mapping, identity, bytes, mediaType: "image/png", ...(visual ? { visual } : {}),
              ...(overlayHidden ? { overlayHidden: true as const } : {}),
              ...(occluded ? { occluded: true as const } : {}) };
          },
          async send({ action, expected, signal }) {
            // Inactive editors need separate key events. Include per-character
            // validation and release time without extending the cancellation grace.
            const typingMs = mode === "background" && action.action === "type"
              ? 10 * Math.min(action.text.length, COMPUTER_USE_LIMITS.textLength)
              : 0;
            await connection.request("send", { action, expected }, signal, 10_000 + typingMs);
          },
        };
      } catch (error) {
        await close();
        throw ComputerUseProviderError.from(error) ?? new ComputerUseProviderError("disconnected");
      }
    },
  };
}
