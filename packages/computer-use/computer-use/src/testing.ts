import { crc32, deflateSync } from "node:zlib";
import { sameGeometry } from "./actions.js";
import { ComputerUseController, type ComputerUseControllerOptions } from "./controller.js";
import {
  ComputerUseProviderError, type ComputerUseFeedback, type ComputerUseGeometry, type ComputerUseImage, type ComputerUseInput,
  type ComputerUseProvider, type ComputerUseProviderEvent, type ComputerUseTarget,
} from "./types.js";

/** A deterministic valid PNG fixture. Only the testing subpath imports zlib. */
export function fakeComputerUseImage(width = 320, height = 200, gray = 128): ComputerUseImage {
  const chunk = (type: string, bytes: Buffer) => {
    const data = Buffer.concat([Buffer.from(type), bytes]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.byteLength);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(data));
    return Buffer.concat([length, data, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const pixels = Buffer.alloc(height * (width + 1), gray);
  for (let row = 0; row < height; row++) pixels[row * (width + 1)] = 0;
  const bytes = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
  return { width, height, mediaType: "image/png", bytes };
}

/** Reuse one instance across controllers to model the native exclusive desktop lock. */
export class FakeComputerUseProvider implements ComputerUseProvider {
  title = "Test window";
  identity = "window-instance-a";
  geometry: ComputerUseGeometry = { x: -100, y: 25, width: 160, height: 100 };
  image = fakeComputerUseImage();
  /** Unspecified means the target has the focus state appropriate for the requested mode. */
  foreground?: boolean;
  interacting = false;
  backgroundAvailable = true;
  occluded = false;
  selections = 0;
  releases = 0;
  readonly feedbacks: ComputerUseFeedback[] = [];
  readonly captures: number[] = [];
  readonly inputs: ComputerUseInput[] = [];
  beforeSelect?: (signal: AbortSignal) => Promise<void>;
  beforeCapture?: (signal: AbortSignal) => Promise<void>;
  beforeSend?: (signal: AbortSignal) => Promise<void>;
  #notify?: (event: ComputerUseProviderEvent) => void;

  emit(event: ComputerUseProviderEvent): void { this.#notify?.(event); }

  async select({ signal, onEvent, mode }: Parameters<ComputerUseProvider["select"]>[0]): Promise<ComputerUseTarget> {
    if (this.#notify) throw new ComputerUseProviderError("busy");
    this.#notify = onEvent;
    this.selections++;
    const close = async () => {
      if (this.#notify !== onEvent) return;
      this.#notify = undefined;
      this.releases++;
    };
    try {
      await this.beforeSelect?.(signal);
      signal.throwIfAborted();
    } catch (error) {
      await close();
      throw error;
    }
    const identity = this.identity;
    const check = (operation: AbortSignal, expected?: ComputerUseGeometry) => {
      const reject = (code: ComputerUseProviderEvent | "cancelled") => { throw new ComputerUseProviderError(code, "not_sent"); };
      if (signal.aborted || operation.aborted || this.#notify !== onEvent) reject("cancelled");
      if (identity !== this.identity) reject("target_lost");
      if (mode === "foreground") {
        if (this.foreground === false) reject("focus_lost");
        if (this.occluded) reject("occluded");
      } else {
        if (this.interacting) reject("target_in_use");
        if (!this.backgroundAvailable) reject("background_unavailable");
      }
      if (expected && !sameGeometry(expected, this.geometry)) reject("geometry_changed");
    };
    return {
      title: this.title, identity, mode, close,
      feedback: async ({ signal, expected, feedback }) => { check(signal, expected); this.feedbacks.push(feedback); },
      capture: async ({ signal, expected, waitForForegroundMs }) => {
        await this.beforeCapture?.(signal);
        check(signal, expected);
        this.captures.push(waitForForegroundMs);
        return { ...this.image, identity, geometry: { ...this.geometry }, wholeWindow: true };
      },
      send: async ({ signal, expected, action }) => {
        await this.beforeSend?.(signal);
        check(signal, expected);
        this.inputs.push(action);
      },
    };
  }
}

export function createFakeComputerUse(options: Partial<ComputerUseControllerOptions> & { provider?: FakeComputerUseProvider } = {}) {
  const provider = options.provider ?? new FakeComputerUseProvider();
  const controller = new ComputerUseController({
    provider, sessionFeedback: options.sessionFeedback, reviewDirect: options.reviewDirect, authorize: options.authorize ?? (() => undefined), verifyArtifact: options.verifyArtifact ?? (async () => false),
  });
  return { provider, controller, port: controller.port };
}
