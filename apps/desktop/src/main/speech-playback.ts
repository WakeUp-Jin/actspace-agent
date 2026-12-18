import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";

// The private working directory is the only variable input. Never interpolate a path or clip into PowerShell.
const windowsPlayer = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$player = [System.Windows.Media.MediaPlayer]::new()
$frame = [System.Windows.Threading.DispatcherFrame]::new()
$script:played = $false
$player.add_MediaFailed({ $frame.Continue = $false })
$player.add_MediaEnded({ $script:played = $true; $frame.Continue = $false })
try {
  $player.Open([Uri]::new([IO.Path]::GetFullPath('speech.mp3')))
  $player.Play()
  [System.Windows.Threading.Dispatcher]::PushFrame($frame)
} finally { $player.Close() }
if (!$script:played) { exit 1 }
`;

export class DesktopSpeechPlayback {
  readonly supported: boolean;
  private readonly root: string;
  private ready: Promise<void>;
  private child: ChildProcess | undefined;
  private settled: Promise<void> = Promise.resolve();
  private finishPlayback: (() => void) | undefined;
  private disposed = false;
  private generation = 0;
  private readonly pending = new Set<Promise<void>>();

  constructor(tmpRoot: string, private readonly spawnPlayer: typeof spawn = spawn, private readonly platform = process.platform) {
    this.supported = platform === "darwin" || platform === "win32";
    this.root = join(tmpRoot, "english-learning-audio");
    this.ready = this.cleanStart();
    // Retain the rejection for play(), but avoid an unhandled rejection during boot.
    void this.ready.catch(() => {});
  }

  play(audio: Uint8Array, signal: AbortSignal): Promise<void> {
    const task = this.playOnce(audio, signal);
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task)).catch(() => {});
    return task;
  }

  private async playOnce(audio: Uint8Array, signal: AbortSignal): Promise<void> {
    const stopping = this.stop();
    const generation = this.generation;
    await Promise.all([this.ready, stopping]);
    signal.throwIfAborted();
    if (this.disposed || !this.supported) throw new Error("语音播放器不可用。");
    if (generation !== this.generation) return;
    const directory = await mkdtemp(join(this.root, "play-"));
    try {
      const path = join(directory, "speech.mp3");
      await writeFile(path, audio, { mode: 0o600 });
      signal.throwIfAborted();
      if (this.disposed || generation !== this.generation) return;
      const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
      const child = this.platform === "win32"
        ? this.spawnPlayer(win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", windowsPlayer],
          { cwd: directory, stdio: "ignore", windowsHide: true, env: { SystemRoot: systemRoot } })
        : this.spawnPlayer("afplay", [path], { stdio: "ignore" });
      this.child = child;
      const playback = new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        let finished = false;
        const finish = (failed: boolean) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer); clearTimeout(killTimer);
          signal.removeEventListener("abort", abort);
          if (this.child === child) { this.child = undefined; this.finishPlayback = undefined; }
          failed && !signal.aborted && generation === this.generation ? reject(new Error("语音播放失败。")) : resolve();
        };
        this.finishPlayback = () => finish(false);
        const abort = () => {
          child.kill("SIGTERM");
          timer = setTimeout(() => {
            child.kill("SIGKILL");
            killTimer = setTimeout(() => finish(false), 1_000);
          }, 1_000);
        };
        child.once("error", () => finish(true));
        child.once("close", (code) => finish(code !== 0));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
      this.settled = playback.catch(() => {});
      await playback;
    } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
  }

  async stop(): Promise<void> {
    this.generation++;
    const child = this.child;
    if (!child) return;
    child.kill("SIGTERM");
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.settled, new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        if (this.child === child) this.finishPlayback?.();
        resolve();
      }, 2_000);
    })]);
    clearTimeout(timer);
  }

  async dispose(): Promise<void> { this.disposed = true; await this.stop(); await Promise.allSettled([...this.pending]); }
  private async cleanStart(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
    await mkdir(this.root, { recursive: true, mode: 0o700 });
  }
}
