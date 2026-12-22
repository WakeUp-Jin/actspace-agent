# Sandbox service

The sandbox service resolves purpose policies, selects a backend, and owns each command through process completion and cleanup.

Concurrent selections share a pending backend probe. A successful result lasts until unregistration. After an unavailable result or exception, the next selection after 60 seconds probes again.

The Windows launcher uses an extended path for working directories of 260 characters or more, including launches gated on a receipt. A failed launch can also close the output pipes with errors. The Host reports the original launch failure and remains available. Individual programs may still impose shorter path limits. Windows commands without a Job Object use asynchronous taskkill with a five-second timeout. Probe and command completion wait for it without blocking the Host event loop. A probe started through `SandboxHostPort.run` can carry a `signal`: aborting it stops the probe's process the way its time limit does, and the result reports `error: "cancelled"`.

On Linux, the `tool` template guards `.git/hooks` and `.git/config` under every writable root instead of requiring `filesystem.write-deny`. Before spawning it snapshots hook content, modes, and config; after completion it restores additions, deletions and modifications. Worktree `.git` pointers and relative `commondir` pointers are resolved before snapshotting and protected against changes. Overlapping commands share the earliest active baseline; filesystem checks and restoration serialize, while commands remain concurrent. Normal process exit checks and restores guards without terminating surviving child processes (for example, a background service). Cancellation and timeout retain the existing process-group cleanup and residual reporting. Explicit caller `denyWrite` requirements still require backend support. macOS retains OS write protection; evaluation templates and approved unsandboxed runs do not use these guards.

`SandboxResult.guard` lists restored paths and failed restorations without changing the process exit code. Consumers must treat a nonempty `failed` list as failure. The shell consumer uses `Command modified <path>; restored.` and `Command modified <path>; restore failed: <reason>`, persists notices in command logs and includes them in foreground results and background completion notifications. Guard work scales with guarded file count and content, independently of Session history. Snapshot failure prevents process creation. Restoration refuses redirected parent paths and reports unsupported file types or inaccessible paths as failures.

Run `pnpm --filter @actspace/sandbox test`. Guard tests use real temporary files and a fake backend; they do not establish Linux Landlock enforcement.

## Process registration

When `beforeStart` is supplied, the launcher waits for the durable receipt before running the command. EOF or a failed receipt prevents execution. POSIX uses a detached group and exec. See `src/test/process-gate.test.ts`.

On Windows x64 the build compiles `native/WindowsJob.cs` with the .NET Framework compiler into `dist/actspace-job.exe`. The desktop ZIP ships this file and its build metadata with the service. A rebuild reuses the executable only when the source, compiler script and output hashes still match. For tracked commands with absolute paths and for Git Bash, the supervisor joins a [Windows job object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) before starting the command. It passes the original argument string and inherits the working directory and output handles. Cancelling the supervisor closes the job and stops its descendants, including children created during startup. Ordinary completion allows a deliberately started service to keep running. This is process lifetime management. The selected sandbox and approval still apply.

Windows hosts without the helper use the earlier process tree cleanup, which can miss a child spawned during cancellation. The native release test requires the helper and checks argument fidelity and termination across three process generations.
