// @vitest-environment node
import { type SpawnOptions, spawn as spawnProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { DesktopSpeechPlayback } from "../speech-playback";

it("uses only a fixed hidden Windows player with local MP3 data and treats stop as cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "英文 & ' $demo "));
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => { queueMicrotask(() => child.emit("close", null)); return true; }) });
  const spawn = vi.fn((_exe: string, _args: string[], _options: SpawnOptions) => child);
  const player = new DesktopSpeechPlayback(root, spawn as unknown as typeof spawnProcess, "win32");
  try {
    expect(player.supported).toBe(true);
    const cancelled = player.play(Buffer.from("pending"), new AbortController().signal);
    await player.stop();
    await cancelled;
    expect(spawn).not.toHaveBeenCalled();
    const playing = player.play(Buffer.from("local bytes"), new AbortController().signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    const [command, args, options] = spawn.mock.calls[0];
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    expect(command).toBe(win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
    expect(args.slice(0, -1)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command"]);
    expect(args.join(" ")).not.toContain(root);
    expect(args.join(" ")).not.toContain("local bytes");
    expect(options).toMatchObject({ stdio: "ignore", windowsHide: true });
    expect(options.shell).toBeFalsy();
    expect(options.env).toEqual({ SystemRoot: systemRoot });
    expect(await readFile(join(String(options.cwd), "speech.mp3"), "utf8")).toBe("local bytes");
    await player.stop();
    await playing;
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(await readdir(join(root, "english-learning-audio"))).toEqual([]);
  } finally { await player.dispose(); await rm(root, { recursive: true, force: true }); }
});

it("keeps unsupported platforms from launching a Windows or macOS player", async () => {
  const root = await mkdtemp(join(tmpdir(), "speech-player-linux-"));
  const spawn = vi.fn();
  const player = new DesktopSpeechPlayback(root, spawn as unknown as typeof spawnProcess, "linux");
  try {
    expect(player.supported).toBe(false);
    await expect(player.play(Buffer.from("test"), new AbortController().signal)).rejects.toThrow("不可用");
    expect(spawn).not.toHaveBeenCalled();
  } finally { await player.dispose(); await rm(root, { recursive: true, force: true }); }
});

// Requires a Windows audio device. Empty MPEG-1 Layer III frames (128 kbps, 48 kHz mono) decode to silence.
it.runIf(process.platform === "win32" && process.env.ACTSPACE_TEST_WINDOWS_SPEECH === "1")("plays, rejects corrupt audio and aborts a native Windows player", async () => {
  const root = await mkdtemp(join(tmpdir(), "语音 [试听] & ' "));
  const spawn = vi.fn((exe: string, args: string[], options: SpawnOptions) => spawnProcess(exe, args, options));
  const player = new DesktopSpeechPlayback(root, spawn as unknown as typeof spawnProcess);
  const silence = Buffer.alloc(384 * 42);
  for (let i = 0; i < silence.length; i += 384) silence.writeUInt32BE(0xfffb94c0, i);
  try {
    const deadline = AbortSignal.timeout(15_000);
    await player.play(silence, deadline);
    expect(deadline.aborted).toBe(false);
    await expect(player.play(Buffer.from("invalid"), AbortSignal.timeout(15_000))).rejects.toThrow("播放失败");
    const controller = new AbortController();
    const playing = player.play(Buffer.concat(Array(15).fill(silence)), controller.signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(3));
    await new Promise(resolve => setTimeout(resolve, 1_500));
    const child = spawn.mock.results[2].value;
    if (!child.pid) throw new Error("Windows player did not start");
    const pid = child.pid;
    expect(child.exitCode).toBeNull();
    controller.abort();
    await playing;
    expect(child.killed).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(await readdir(join(root, "english-learning-audio"))).toEqual([]);
  } finally { await player.dispose(); await rm(root, { recursive: true, force: true }); }
}, 40_000);

it("cancels the actual player lifecycle and removes private temporary audio on success and error", async () => {
  const root = await mkdtemp(join(tmpdir(), "speech-player-test-"));
  const children: Array<EventEmitter & { kill: ReturnType<typeof vi.fn> }> = [];
  const spawn = vi.fn(() => { const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => { queueMicrotask(() => child.emit("close", null)); return true; }) }); children.push(child); return child; });
  const player = new DesktopSpeechPlayback(root, spawn as any, "darwin");
  try {
    const controller = new AbortController();
    const first = player.play(new Uint8Array([1, 2]), controller.signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    const [command, args, options] = spawn.mock.calls[0] as unknown as [string, string[], unknown];
    expect(command).toBe("afplay"); expect(options).toEqual({ stdio: "ignore" });
    expect(await readFile(args[0])).toEqual(Buffer.from([1, 2]));
    controller.abort(); await first; await player.stop();
    expect(children[0].kill).toHaveBeenCalledWith("SIGTERM");
    expect(await readdir(join(root, "english-learning-audio"))).toEqual([]);
    const second = player.play(new Uint8Array([3]), new AbortController().signal);
    const rejected = expect(second).rejects.toThrow("播放失败");
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
    children[1].emit("error", new Error("internal path canary"));
    await rejected;
    expect(await readdir(join(root, "english-learning-audio"))).toEqual([]);
    const stalled = player.play(new Uint8Array([4]), new AbortController().signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(3));
    children[2].kill.mockImplementation(() => true);
    await player.dispose(); await player.dispose();
    await stalled;
    expect(children[2].kill).toHaveBeenCalledWith("SIGKILL");
    expect(await readdir(join(root, "english-learning-audio"))).toEqual([]);
    await expect(player.play(new Uint8Array([1]), new AbortController().signal)).rejects.toThrow("不可用");
  } finally { await player.dispose(); await rm(root, { recursive: true, force: true }); }
});
