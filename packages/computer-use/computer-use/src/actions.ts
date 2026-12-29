import {
  COMPUTER_USE_ACTIVITIES, COMPUTER_USE_KEYS, COMPUTER_USE_LIMITS as limits, ComputerUseProviderError,
  type ComputerUseAction, type ComputerUseFeedback, type ComputerUseCapture, type ComputerUseGeometry,
  type ComputerUseInput, type ComputerUsePoint,
} from "./types.js";

type Params = Record<string, unknown>;
function object(value: unknown): value is Params {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function point(value: unknown): value is ComputerUsePoint {
  return object(value) && Object.keys(value).length === 2 && Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y);
}
function delta(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= limits.scrollPixels;
}
function identifier(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function isFeedbackAction(action: ComputerUseAction): action is ComputerUseFeedback {
  return action.action === "say" || action.action === "answer" || action.action === "draw";
}

function displayText(value: unknown, limit: number, multiline = false): boolean {
  return typeof value === "string" && value.length <= limit && value.trim().length > 0 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(multiline ? value.replaceAll("\n", "") : value) &&
    !/(?:https?:\/\/|www\.|actspace:)/iu.test(value);
}

function marks(value: unknown, answer = false): boolean {
  let hint = false;
  return Array.isArray(value) && value.length <= 6 && value.every(mark => {
    if (!object(mark) || !Number.isSafeInteger(mark.x) || !Number.isSafeInteger(mark.y)) return false;
    const { kind, number, label, x2, y2 } = mark;
    if (Object.keys(mark).some(key => !["kind", "x", "y", "x2", "y2", "number", "label"].includes(key)) ||
        (label !== undefined && !displayText(label, 24)) ||
        (number !== undefined && !(typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= 6))) return false;
    if (kind === "step" || kind === "label")
      return x2 === undefined && y2 === undefined && (kind === "step" ? number !== undefined : label !== undefined);
    if (kind === "hint") {
      if (!answer || hint || !label || number !== undefined) return false;
      hint = true;
    }
    return Number.isSafeInteger(x2) && Number.isSafeInteger(y2) &&
      (kind === "arrow" ? mark.x !== x2 || mark.y !== y2 :
        (kind === "circle" || kind === "box" || kind === "hint") && mark.x !== x2 && mark.y !== y2);
  });
}

/** Reject unknown fields, including scripts, target selectors and caller-supplied grants. */
export function isComputerUseAction(value: unknown): value is ComputerUseAction {
  if (!object(value)) return false;
  const { action, frameId } = value;
  const only = (...keys: string[]) => Object.keys(value).every(key => key === "action" || keys.includes(key));
  if (action === "screenshot") {
    if (Object.hasOwn(value, "activity") && !COMPUTER_USE_ACTIVITIES.some(name => name === value.activity)) return false;
    if (only("activity")) return true;
    const plain = (text: unknown, length: number) => typeof text === "string" && text.length <= length &&
      text.trim().length > 0 && text.trim() === text && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
    if (only("caption", "activity")) return plain(value.caption, limits.captionLength);
    return only("application", "purpose", "activity", "bringToFront") &&
      (!Object.hasOwn(value, "bringToFront") || typeof value.bringToFront === "boolean") &&
      plain(value.application, 128) && plain(value.purpose, 256);
  }
  if (action === "wait") return only("ms") && typeof value.ms === "number" && Number.isSafeInteger(value.ms)
    && value.ms > 0 && value.ms <= limits.waitMs;
  if (action === "list_frames") return only("cursor", "limit")
    && (value.cursor === undefined || (typeof value.cursor === "string" && value.cursor.length > 0 && value.cursor.length <= 512))
    && (value.limit === undefined || (typeof value.limit === "number" && Number.isSafeInteger(value.limit) && value.limit > 0 && value.limit <= limits.maxPageSize));
  if (!identifier(frameId)) return false;
  if (Object.hasOwn(value, "requestDirect")) {
    if (value.requestDirect !== true || !["click", "type", "key", "scroll", "drag"].includes(String(action))) return false;
    const { requestDirect: _, ...rest } = value;
    return isComputerUseAction(rest);
  }
  const position = Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y);
  switch (action) {
    case "say": return only("frameId", "text", "x", "y") && displayText(value.text, 80)
      && (position || only("frameId", "text"));
    case "answer": return only("frameId", "text", "marks") && displayText(value.text, 500, true)
      && (value.marks === undefined || marks(value.marks, true));
    case "draw": return only("frameId", "marks") && marks(value.marks);
    case "recall_frame": return only("frameId");
    case "guide": case "preview": case "move": return only("frameId", "x", "y") && position;
    case "click": return only("frameId", "x", "y", "button", "count") && position
      && (value.button === undefined || value.button === "left" || value.button === "right")
      && (value.count === undefined || value.count === 1 || (value.count === 2 && value.button !== "right"));
    case "scroll": return only("frameId", "x", "y", "deltaX", "deltaY") && position
      && delta(value.deltaX) && delta(value.deltaY) && (value.deltaX !== 0 || value.deltaY !== 0);
    case "drag": return only("frameId", "from", "to") && point(value.from) && point(value.to);
    case "key": return only("frameId", "key") && COMPUTER_USE_KEYS.some(key => value.key === key);
    case "type": return only("frameId", "text") && typeof value.text === "string" && value.text.length > 0
      && value.text.length <= limits.textLength && !/\p{Cc}/u.test(value.text);
    default: return false;
  }
}

export type ComputerUseMapping = Pick<ComputerUseCapture, "width" | "height" | "geometry" | "wholeWindow">;

export function sameGeometry(a: ComputerUseGeometry, b: ComputerUseGeometry): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** The shorter image side may differ from proportional scaling by at most one rounded pixel. */
export function validateComputerUseMapping(mapping: ComputerUseMapping): void {
  const { width, height, geometry: g } = mapping;
  if (!mapping.wholeWindow || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
    || width < 1 || height < 1 || Math.max(width, height) > limits.imageEdge
    || ![g.x, g.y, g.width, g.height].every(v => Number.isFinite(v) && Math.abs(v) <= 1_000_000)
    || g.width < 1 || g.height < 1
    || Math.abs(width * g.height - height * g.width) > Math.max(g.width, g.height)
    || Math.max(width / g.width, height / g.height) > 4) {
    throw new ComputerUseProviderError("invalid_geometry", "not_sent");
  }
}

/** Map once, from a pixel's center in the encoded image into global logical points. */
export function computerUseScreenPoint(mapping: ComputerUseMapping, point: ComputerUsePoint): ComputerUsePoint {
  validateComputerUseMapping(mapping);
  const { width, height, geometry } = mapping;
  if (!Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)
    || point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
    throw new ComputerUseProviderError("out_of_bounds", "not_sent");
  }
  return {
    x: geometry.x + (point.x + 0.5) * geometry.width / width,
    y: geometry.y + (point.y + 0.5) * geometry.height / height,
  };
}

export function mapFeedback(mapping: ComputerUseMapping, feedback: ComputerUseFeedback): ComputerUseFeedback {
  const map = (x: number, y: number) => computerUseScreenPoint(mapping, { x, y });
  if (feedback.action === "say") return feedback.x === undefined ? feedback : { ...feedback, ...map(feedback.x, feedback.y!) };
  if (!feedback.marks) return feedback;
  return { ...feedback, marks: feedback.marks.map(mark => {
    const start = map(mark.x, mark.y);
    if (mark.x2 === undefined) return { ...mark, ...start };
    const end = map(mark.x2, mark.y2!);
    return { ...mark, ...start, x2: end.x, y2: end.y };
  }) };
}

export function mapInput(mapping: ComputerUseMapping, input: ComputerUseInput): ComputerUseInput {
  const map = (point: ComputerUsePoint) => computerUseScreenPoint(mapping, point);
  switch (input.action) {
    case "drag": return { action: "drag", from: map(input.from), to: map(input.to) };
    case "click": case "move": case "scroll": return { ...input, ...map(input) };
    case "key": case "type": return input;
  }
}

/** Check the encoded PNG dimensions without decoding the image or allocating a second buffer. */
export function validateCapture(image: ComputerUseCapture): void {
  validateComputerUseMapping(image);
  if (image.bytes.byteLength > limits.imageBytes) throw new ComputerUseProviderError("image_limit");
  const view = new DataView(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength);
  if (image.mediaType !== "image/png" || view.byteLength < 33 || view.getUint32(0) !== 0x89504e47
    || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452
    || view.getUint32(16) !== image.width || view.getUint32(20) !== image.height) {
    throw new ComputerUseProviderError("capture_failed");
  }
}
