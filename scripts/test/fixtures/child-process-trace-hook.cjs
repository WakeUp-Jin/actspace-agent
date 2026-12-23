// 由 scripts/test/platform.test.mjs 注入被测进程：Node 用 `--require`，Electron 主进程用 `-r`（所以是 CommonJS）。
// 进程每启动一个子进程，就往 ACTSPACE_CHILD_PROCESS_TRACE 指的文件追加一行 `{ start, blocking, file, args, at }`，
// 子进程结束时追加一行 `{ end, at }`；进程报告就绪（Host 的 `listening`、桌面端的 `desktop-ready`）时追加一行 `{ ready, at }`。
// `blocking` 是同步启动的（spawnSync、execFileSync、execSync）：它跑完之前这个进程什么都做不了。只在测试里用，不进产品。
//
// 看得到的：node:child_process 的全部入口。异步的几种（spawn、exec、execFile、fork）最后都调 ChildProcess.prototype.spawn。
// 看不到的：原生模块自己启动的进程。
const childProcess = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const { performance } = require("node:perf_hooks");

const target = process.env.ACTSPACE_CHILD_PROCESS_TRACE;
if (target) {
  // 只记这一个进程：它启动的子进程会继承环境变量，加载到这个文件也不再记。
  delete process.env.ACTSPACE_CHILD_PROCESS_TRACE;
  const now = () => performance.timeOrigin + performance.now();
  const record = entry => { appendFileSync(target, `${JSON.stringify(entry)}\n`); };
  let next = 0;
  const started = (blocking, file, args, at) => {
    const id = ++next;
    record({ start: id, blocking, file: String(file ?? ""), args: Array.isArray(args) ? args.map(String) : [], at });
    return id;
  };

  for (const name of ["spawnSync", "execFileSync", "execSync"]) {
    const original = childProcess[name];
    const wrapped = function (...args) {
      const at = now();
      try { return original.apply(this, args); }
      finally { record({ end: started(true, args[0], args[1], at), at: now() }); }
    };
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    childProcess[name] = wrapped;
  }
  const { spawn } = childProcess.ChildProcess.prototype;
  childProcess.ChildProcess.prototype.spawn = function (options) {
    // 这里的 args 第一项是 argv0，去掉以后和同步那几种记下的一样，只有参数。
    const id = started(false, options?.file, options?.args?.slice(1), now());
    this.once("exit", () => record({ end: id, at: now() }));
    return spawn.call(this, options);
  };
  // 用 `import { execFileSync } from "node:child_process"` 的模块拿到的也是换过的函数。
  syncBuiltinESMExports();

  const { send } = process;
  if (send) {
    process.send = function (message, ...rest) {
      if (message?.kind === "listening" || message?.kind === "desktop-ready") record({ ready: message.kind, at: now() });
      return send.call(this, message, ...rest);
    };
  }
}
