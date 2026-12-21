import { spawn } from "node:child_process";
import { platform, release } from "node:os";
import { isAbsolute } from "node:path";
import {
  COMPUTER_USE_LIMITS,
  ComputerUseProviderError,
  isComputerUseMode,
  type ComputerUseGeometry,
  type ComputerUseProvider,
  type ComputerUseTarget,
  validateComputerUseMapping,
} from "@actspace/computer-use";
import { Connection } from "./connection.js";

// SCContentFilter.includedWindows was introduced in macOS 15.2 (Darwin 24.2).
function supported(): boolean {
  const [major, minor] = release().split(".").map(Number);
  return platform() === "darwin" && (major > 24 || (major === 24 && minor >= 2));
}

export function createMacOSComputerUseProvider({
  helperPath, visualCursor,
}: { helperPath: string; visualCursor?: () => boolean }): ComputerUseProvider {
  return {
    async select({ signal, onEvent, mode }): Promise<ComputerUseTarget> {
      if (signal.aborted) throw new ComputerUseProviderError("cancelled");
      if (!isComputerUseMode(mode)) throw new ComputerUseProviderError("invalid_action", "not_sent");
      if (!supported()) throw new ComputerUseProviderError("unsupported");
      if (!isAbsolute(helperPath)) throw new ComputerUseProviderError("disconnected");
      let connection: Connection;
      try {
        // Only launch the bundled executable on an explicit picker request. No shell or inherited credentials.
        const child = spawn(helperPath, [], { stdio: "pipe", cwd: "/", env: {} });
        connection = new Connection(child, onEvent);
      } catch {
        throw new ComputerUseProviderError("disconnected");
      }

      const close = () => {
        signal.removeEventListener("abort", abort);
        return connection.close();
      };
      const abort = () => {
        void close();
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        const { identity, title, mode: confirmed } = await connection.request(
          "select", { mode, visualCursor: visualCursor?.() ?? true }, signal, 120_000,
        );
        // An older helper may ignore unknown fields and send global foreground input.
        if (confirmed !== mode) {
          throw new ComputerUseProviderError(mode === "background" ? "background_unavailable" : "disconnected", "not_sent");
        }
        if (typeof identity !== "string" || !identity || identity.length > 128 || typeof title !== "string") {
          throw new ComputerUseProviderError("disconnected");
        }
        return {
          identity,
          mode,
          title: title.replace(/\p{Cc}/gu, " ").slice(0, 512),
          suspend: () => connection.hideCursor(),
          close,
          async capture({ expected, signal, waitForForegroundMs }) {
            if (
              !Number.isInteger(waitForForegroundMs) ||
              (mode === "background" && waitForForegroundMs !== 0) ||
              waitForForegroundMs < 0 ||
              waitForForegroundMs > COMPUTER_USE_LIMITS.handoffMs
            ) {
              throw new ComputerUseProviderError("invalid_action", "not_sent");
            }
            const frame = await connection.request(
              "capture",
              { expected, waitForForegroundMs },
              signal,
              15_000 + waitForForegroundMs,
            );
            if (frame.identity !== identity) throw new ComputerUseProviderError("target_lost");
            if (frame.wholeWindow !== true) throw new ComputerUseProviderError("invalid_geometry");
            const { geometry, width, height, png } = frame;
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
            return { ...mapping, identity, bytes, mediaType: "image/png" };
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
