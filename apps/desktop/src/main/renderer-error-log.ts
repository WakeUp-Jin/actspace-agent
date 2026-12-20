/**
 * 主窗口页面的报错写进主进程日志：页面里 error 级的控制台输出，以及渲染进程退出。
 * 渲染出错、没接住的异常和 Promise 拒绝、浏览器自己报的加载失败都在 error 这一级。
 * 页面不用配合，bridge 没起来或页面已经白屏时照样能记。
 *
 * 页面可能每帧报一次错，而日志文件只在启动时滚动，所以写之前先脱敏、截断，再限量：
 * 同一分钟里相同的只写一次，不同的最多写 `perWindow` 条，应用这次运行最多写 `perRun` 条。
 */
import { redactToolText, sliceWholeChars } from "@actspace/shared/runtime-v2";

type Log = (message: string, details?: Record<string, unknown>) => void;

/** `console-message` 事件里这里用到的字段。 */
type ConsoleMessage = {
  readonly level: string;
  readonly message: string;
  readonly lineNumber: number;
  readonly sourceId: string;
  readonly frame?: { readonly parent: unknown } | null;
};

type RendererContents = {
  on(event: "console-message", listener: (event: ConsoleMessage) => void): unknown;
  on(event: "render-process-gone", listener: (event: unknown, details: { readonly reason: string; readonly exitCode: number }) => void): unknown;
};

export type RendererErrorLogLimits = {
  readonly windowMs: number;
  readonly perWindow: number;
  readonly perRun: number;
  /** 一条正文最多多少个字符。 */
  readonly maxChars: number;
};

export const RENDERER_ERROR_LOG_LIMITS: RendererErrorLogLimits = { windowMs: 60_000, perWindow: 20, perRun: 500, maxChars: 8000 };

const TRUNCATED = "…[truncated]";
const MAX_SOURCE_CHARS = 300;

export class RendererErrorLog {
  private windowStart = Number.NEGATIVE_INFINITY;
  /** 这个时间窗里写过的正文。 */
  private readonly written = new Set<string>();
  private repeated = 0;
  private dropped = 0;
  private total = 0;

  constructor(
    private readonly log: Log,
    private readonly limits: RendererErrorLogLimits = RENDERER_ERROR_LOG_LIMITS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** 加载页面之前调用，页面启动阶段的报错才记得到。 */
  attach(contents: RendererContents): void {
    contents.on("console-message", (event) => {
      if (event.level !== "error" || this.total >= this.limits.perRun || fromSubframe(event)) return;
      this.record(event);
    });
    contents.on("render-process-gone", (_event, details) => {
      this.log("renderer process gone", { reason: details.reason, exitCode: details.exitCode });
    });
  }

  private record(event: ConsoleMessage): void {
    const { windowMs, perWindow, perRun, maxChars } = this.limits;
    const at = this.now();
    if (at - this.windowStart >= windowMs) this.startWindow(at);
    if (this.written.size >= perWindow) {
      // 之后可能再没有输出，等不到下一个时间窗补数，所以第一次丢弃时先留一条。
      if (this.dropped === 0) this.log("renderer console errors over limit", { limit: perWindow, windowSeconds: windowMs / 1000 });
      this.dropped += 1;
      return;
    }
    const text = clip(event.message, maxChars);
    if (this.written.has(text)) {
      this.repeated += 1;
      return;
    }
    this.written.add(text);
    this.total += 1;
    this.log("renderer console error", {
      text,
      ...(event.sourceId ? { source: clip(event.sourceId, MAX_SOURCE_CHARS), line: event.lineNumber } : {}),
    });
    if (this.total >= perRun) this.log("renderer console errors stopped", { limit: perRun });
  }

  private startWindow(at: number): void {
    if (this.repeated > 0 || this.dropped > 0) {
      this.log("renderer console errors skipped", { repeated: this.repeated, dropped: this.dropped });
    }
    this.windowStart = at;
    this.written.clear();
    this.repeated = 0;
    this.dropped = 0;
  }
}

/** 页面里嵌的子页面不是应用自己的界面，它的输出不记。 */
function fromSubframe(event: ConsoleMessage): boolean {
  try {
    return Boolean(event.frame?.parent);
  } catch {
    // 帧已经销毁时读不到。这里抛出去会成为主进程的未捕获异常，所以当作主页面照记。
    return false;
  }
}

/** 先脱敏再截断：反过来的话，卡在截断处的密钥只剩半截，认不出来，会留在日志里。 */
function clip(text: string, maxChars: number): string {
  const clean = redact(text);
  return clean.length <= maxChars ? clean : sliceWholeChars(clean, maxChars - TRUNCATED.length) + TRUNCATED;
}

/**
 * 去掉的三类和模型服务处理上游错误文本时一样（`redactLlmText`）：密钥、Bearer 令牌、网址里的用户名和密码。
 * 这里的正文长度由页面决定，所以每个正则都从固定的字面量开始匹配，处理时间和长度成正比。
 */
function redact(text: string): string {
  return redactToolText(text)
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/:\/\/[^@\s/]+@/g, "://[REDACTED]@");
}
