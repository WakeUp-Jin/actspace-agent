import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followThemeBackground, parseThemeSource, StartupTheme, windowBackground, type ThemeSource } from "../startup-theme";

describe("window background", () => {
  it("matches the page background token of each theme", async () => {
    const tokens = await readFile(new URL("../../renderer/styles/tokens.css", import.meta.url), "utf8");
    const pageBackground = (selector: string) => {
      const block = tokens.slice(tokens.indexOf(`${selector} {`));
      return /--act-color-bg:\s*(#[0-9a-f]{6});/.exec(block)?.[1];
    };
    expect(tokens.indexOf(":root {")).toBe(0);
    expect(windowBackground(false)).toBe(pageBackground(":root"));
    expect(windowBackground(true)).toBe(pageBackground(':root[data-theme="dark"]'));
    expect(windowBackground(true)).not.toBe(windowBackground(false));
  });

  it("follows theme changes until the window closes", () => {
    const theme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
    const win = Object.assign(new EventEmitter(), { setBackgroundColor: vi.fn() });
    followThemeBackground(win, theme);
    expect(win.setBackgroundColor).not.toHaveBeenCalled();

    theme.shouldUseDarkColors = true;
    theme.emit("updated");
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(windowBackground(true));
    theme.shouldUseDarkColors = false;
    theme.emit("updated");
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(windowBackground(false));

    // 窗口销毁后再调 setBackgroundColor 会抛错，所以关窗时必须摘掉监听。
    win.emit("closed");
    expect(theme.listenerCount("updated")).toBe(0);
    theme.emit("updated");
    expect(win.setBackgroundColor).toHaveBeenCalledTimes(2);
  });
});

describe("saved theme", () => {
  let dir: string;
  let file: string;
  // 每条用例一个新的 log：上一条用例要是还有写入在排队，目录删掉后它会失败并记一条日志，不能记到后面的用例上。
  let log = vi.fn();
  const saved = () => readFile(file, "utf8").catch(() => null);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "startup-theme-"));
    file = join(dir, "startup-theme.json");
    log = vi.fn();
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("reads only the three theme modes and treats everything else as system", () => {
    expect(parseThemeSource('{"themeSource":"dark"}')).toBe("dark");
    expect(parseThemeSource('{"themeSource":"light"}\n')).toBe("light");
    expect(parseThemeSource('{"themeSource":"system"}')).toBe("system");
    for (const raw of ["", "{", "null", "7", '"dark"', "{}", '{"themeSource":"sepia"}', '{"themeSource":1}']) {
      expect(parseThemeSource(raw)).toBe("system");
    }
  });

  it("starts with the system theme when nothing was saved and writes nothing for it", async () => {
    const nativeTheme = { themeSource: "dark" as ThemeSource };
    const theme = new StartupTheme(file, nativeTheme, log);
    await theme.restore();
    expect(nativeTheme.themeSource).toBe("system");

    // 渲染端每次启动都会把当前主题同步过来；默认的「跟随系统」不该产生文件。
    theme.set("system");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await saved()).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it("restores the saved theme before the window exists and survives a restart", async () => {
    const first = { themeSource: "system" as ThemeSource };
    const theme = new StartupTheme(file, first, log);
    await theme.restore();
    theme.set("dark");
    expect(first.themeSource).toBe("dark");
    await vi.waitFor(async () => expect(await saved()).toBe('{"themeSource":"dark"}\n'));

    const second = { themeSource: "system" as ThemeSource };
    await new StartupTheme(file, second, log).restore();
    expect(second.themeSource).toBe("dark");
  });

  it("does not rewrite the file when the renderer replays the same theme", async () => {
    await writeFile(file, '{"themeSource":"light"}\n');
    const nativeTheme = { themeSource: "system" as ThemeSource };
    const theme = new StartupTheme(file, nativeTheme, log);
    await theme.restore();
    await rm(file);

    theme.set("light");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(nativeTheme.themeSource).toBe("light");
    expect(await saved()).toBeNull();
  });

  it("keeps the last choice when the theme is switched several times in a row", async () => {
    const nativeTheme = { themeSource: "system" as ThemeSource };
    const theme = new StartupTheme(file, nativeTheme, log);
    await theme.restore();
    // 最后一个值在前面不能出现过：等到它落盘，前面排队的写入才一定都写完了。
    // 出现过的话，下面等到的可能是中途那一次，后面几次还没写，用例就结束了。
    for (const mode of ["dark", "system", "dark", "system", "light"] as const) theme.set(mode);
    expect(nativeTheme.themeSource).toBe("light");
    await vi.waitFor(async () => expect(await saved()).toBe('{"themeSource":"light"}\n'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await saved()).toBe('{"themeSource":"light"}\n');
  });

  it("falls back to system on a damaged file and repairs it on the next change", async () => {
    await writeFile(file, '{"themeSource":"da');
    const nativeTheme = { themeSource: "dark" as ThemeSource };
    const theme = new StartupTheme(file, nativeTheme, log);
    await theme.restore();
    expect(nativeTheme.themeSource).toBe("system");
    theme.set("dark");
    await vi.waitFor(async () => expect(await saved()).toBe('{"themeSource":"dark"}\n'));
  });

  it("still applies the theme when the file cannot be written", async () => {
    const nativeTheme = { themeSource: "system" as ThemeSource };
    const theme = new StartupTheme(join(dir, "missing", "startup-theme.json"), nativeTheme, log);
    await theme.restore();
    theme.set("dark");
    expect(nativeTheme.themeSource).toBe("dark");
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("startup theme save failed", { error: expect.stringContaining("ENOENT") }));

    // 一次失败不能卡住后面的写入。
    theme.set("light");
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(nativeTheme.themeSource).toBe("light");
  });
});
