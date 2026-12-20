/**
 * 用户选的主题存在渲染端的 localStorage 里，主进程要等页面脚本跑起来才收得到。
 * 这里在桌面端目录留一份副本，建窗口之前恢复 `nativeTheme.themeSource`：窗口底色和页面第一帧
 * （`index.html` 默认 `data-theme="system"`，跟 `prefers-color-scheme` 走）就都是用户选的主题，不会先亮一下再变暗。
 * 副本缺失或损坏时按「跟随系统」启动，渲染端起来后会再同步一次。
 */
import { readFile, writeFile } from "node:fs/promises";

export type ThemeSource = "light" | "dark" | "system";

type ThemeState = {
  readonly shouldUseDarkColors: boolean;
  on(event: "updated", listener: () => void): unknown;
  off(event: "updated", listener: () => void): unknown;
};

type ThemedWindow = {
  setBackgroundColor(color: string): void;
  once(event: "closed", listener: () => void): unknown;
};

/** 页面画出第一帧之前窗口里只有这个颜色。和 `tokens.css` 的 `--act-color-bg` 一致，由测试核对。 */
export function windowBackground(dark: boolean): string {
  return dark ? "#181916" : "#f7f7f5";
}

/** 运行中换主题后窗口底色跟着换：拉伸窗口时，页面还没画到的新区域露出的是它。 */
export function followThemeBackground(win: ThemedWindow, theme: ThemeState): void {
  const sync = () => win.setBackgroundColor(windowBackground(theme.shouldUseDarkColors));
  theme.on("updated", sync);
  win.once("closed", () => theme.off("updated", sync));
}

export function parseThemeSource(raw: string): ThemeSource {
  try {
    const value: unknown = (JSON.parse(raw) as { themeSource?: unknown } | null)?.themeSource;
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export class StartupTheme {
  private saved: ThemeSource = "system";
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly nativeTheme: { themeSource: ThemeSource },
    private readonly log: (message: string, details: Record<string, unknown>) => void,
  ) {}

  async restore(): Promise<void> {
    this.saved = parseThemeSource(await readFile(this.file, "utf8").catch(() => ""));
    this.nativeTheme.themeSource = this.saved;
  }

  /** 渲染端每次启动、每次改外观都会同步一次；主题没变就不写盘。 */
  set(mode: ThemeSource): void {
    this.nativeTheme.themeSource = mode;
    if (mode === this.saved) return;
    this.saved = mode;
    // 排队写：连续切换时，最后落盘的一定是最后一次选择。
    this.writing = this.writing
      .then(() => writeFile(this.file, `${JSON.stringify({ themeSource: mode })}\n`, "utf8"))
      .catch((error: unknown) => this.log("startup theme save failed", { error: error instanceof Error ? error.message : String(error) }));
  }
}
