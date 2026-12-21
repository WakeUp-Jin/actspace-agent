// 由 scripts/test/fixtures/host-startup-reads.mjs 用 `--import` 注入 Host 进程，Host 的工作线程和它 fork 出来的 Node 子进程也会加载。
// 进程每次通过 node:fs 读文件内容，就往 ACTSPACE_READ_TRACE 指的文件追加一行 `{ path, bytes }`；
// Host 报告启动结果时追加一行 `{ ready }`，这一行之前的就是启动到就绪读的。只在测试里用，不进产品。
//
// 看得到的：readFile、read、readv 的同步、回调、Promise 三种写法，FileHandle 上的读，以及建在它们上面的
// createReadStream、readline；Node 加载模块时读源码也走 readFileSync，一样记下来。
// 看不到的：SQLite 这类原生代码自己读的文件，目录列举和 stat。
// 读一个不是从这里记下的 open 拿到的文件描述符，记成 `fd:<号>`，测试看到就失败：那说明有一种打开文件的办法没有被数到。
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const target = process.env.ACTSPACE_READ_TRACE;
if (target) {
  const out = fs.openSync(target, "a");
  const { writeSync } = fs;
  const record = (entry) => { writeSync(out, `${JSON.stringify(entry)}\n`); };

  const fdPaths = new Map();
  const handlePaths = new WeakMap();
  const pathOf = (value) => typeof value === "string" ? value : Buffer.isBuffer(value) ? value.toString() : value instanceof URL ? fileURLToPath(value) : undefined;
  /** readFile 这一族的第一个参数可以是路径、文件描述符或 FileHandle。 */
  const sourceOf = (value) => typeof value === "number" ? fdPaths.get(value) ?? `fd:${value}` : handlePaths.get(value) ?? pathOf(value) ?? "fd:?";
  const sizeOf = (value) => typeof value === "string" ? Buffer.byteLength(value) : value?.byteLength ?? 0;
  // 同步的 readFile 在 Node 里面是用这里的 openSync、readSync 实现的，里外只记一次。
  let insideReadFile = false;
  const read = (source, bytes) => { if (bytes > 0 && !insideReadFile) record({ path: source, bytes }); };

  /** 换掉 owner[name]。原函数自己带的属性要原样留着（util.promisify 靠它们知道回调有几个结果）。 */
  const wrap = (owner, name, make) => {
    const original = owner[name];
    const wrapped = make(original);
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    owner[name] = wrapped;
  };
  /** 回调写法：回调总是最后一个参数，成功时 `observe` 拿到回调的结果。 */
  const withCallback = (observe) => (original) => function (...args) {
    const callback = args.at(-1);
    if (typeof callback !== "function") return original.apply(this, args);
    const first = args[0];
    args[args.length - 1] = function (error, ...results) {
      if (!error) observe(first, ...results);
      return callback.call(this, error, ...results);
    };
    return original.apply(this, args);
  };

  wrap(fs, "openSync", (original) => function (path, ...rest) {
    const fd = original.call(this, path, ...rest);
    fdPaths.set(fd, pathOf(path));
    return fd;
  });
  wrap(fs, "open", withCallback((path, fd) => { fdPaths.set(fd, pathOf(path)); }));
  // 文件描述符的号会被重用。关掉时忘掉它，之后不经过这里打开的同号描述符才不会被记到旧路径上。
  wrap(fs, "closeSync", (original) => function (fd, ...rest) { fdPaths.delete(fd); return original.call(this, fd, ...rest); });
  wrap(fs, "close", (original) => function (fd, ...rest) { fdPaths.delete(fd); return original.call(this, fd, ...rest); });

  for (const name of ["readSync", "readvSync"]) {
    wrap(fs, name, (original) => function (fd, ...rest) {
      const bytes = original.call(this, fd, ...rest);
      read(sourceOf(fd), bytes);
      return bytes;
    });
  }
  for (const name of ["read", "readv"]) wrap(fs, name, withCallback((fd, bytes) => read(sourceOf(fd), bytes)));
  wrap(fs, "readFileSync", (original) => function (source, ...rest) {
    const outermost = !insideReadFile;
    insideReadFile = true;
    let content;
    try { content = original.call(this, source, ...rest); } finally { if (outermost) insideReadFile = false; }
    read(sourceOf(source), sizeOf(content));
    return content;
  });
  wrap(fs, "readFile", withCallback((source, content) => read(sourceOf(source), sizeOf(content))));

  wrap(fs.promises, "open", (original) => async function (path, ...rest) {
    const handle = await original.call(this, path, ...rest);
    handlePaths.set(handle, pathOf(path));
    return handle;
  });
  wrap(fs.promises, "readFile", (original) => async function (source, ...rest) {
    const content = await original.call(this, source, ...rest);
    read(sourceOf(source), sizeOf(content));
    return content;
  });
  // FileHandle 的类不导出，借一个打开的文件拿到它的原型。
  const probe = await fs.promises.open(process.execPath, "r");
  const fileHandle = Object.getPrototypeOf(probe);
  await probe.close();
  for (const name of ["read", "readv"]) {
    wrap(fileHandle, name, (original) => async function (...args) {
      const result = await original.apply(this, args);
      read(sourceOf(this), result.bytesRead);
      return result;
    });
  }
  wrap(fileHandle, "readFile", (original) => async function (...args) {
    const content = await original.apply(this, args);
    read(sourceOf(this), sizeOf(content));
    return content;
  });
  syncBuiltinESMExports();

  const send = process.send?.bind(process);
  if (send) {
    process.send = (message, ...rest) => {
      if (message?.kind === "listening" || message?.kind === "failed") record({ ready: message.kind });
      return send(message, ...rest);
    };
  }
}
