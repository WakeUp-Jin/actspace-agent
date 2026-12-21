// 给 host-startup-scale.test.mjs 核对 read-trace-hook.mjs 用：带着钩子运行这个文件，它用每一种读法把 argv[2] 指的文件完整读一遍，
// 每种读法开始前往记录里写一行 `{ case }`。测试据此核对每种读法都被数到、而且只数了一次。
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { open, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { Worker, isMainThread } from "node:worker_threads";

const file = process.argv[2];
const size = fs.statSync(file).size;
const drain = async (lines) => { for await (const line of lines) void line; };
const withFd = (use) => { const fd = fs.openSync(file, "r"); try { return use(fd); } finally { fs.closeSync(fd); } };
const withHandle = async (use) => { const handle = await open(file); try { return await use(handle); } finally { await handle.close(); } };

const cases = {
  "readFileSync": () => fs.readFileSync(file),
  "readFileSync utf8": () => fs.readFileSync(file, "utf8"),
  "readFileSync(fd)": () => withFd((fd) => fs.readFileSync(fd)),
  "readSync": () => withFd((fd) => { const buffer = Buffer.alloc(4096); for (let at = 0; at < size;) at += fs.readSync(fd, buffer, 0, buffer.length, at); }),
  "readvSync": () => withFd((fd) => fs.readvSync(fd, [Buffer.alloc(size)], 0)),
  "readFile 回调": () => promisify(fs.readFile)(file),
  "read 回调": async () => {
    const fd = await promisify(fs.open)(file, "r");
    try { await promisify(fs.read)(fd, Buffer.alloc(size), 0, size, 0); } finally { await promisify(fs.close)(fd); }
  },
  "promises.readFile": () => readFile(file, "utf8"),
  "promises.readFile(handle)": () => withHandle((handle) => readFile(handle)),
  "handle.readFile": () => withHandle((handle) => handle.readFile()),
  "handle.read": () => withHandle(async (handle) => { const buffer = Buffer.alloc(4096); for (let at = 0; at < size;) at += (await handle.read(buffer, 0, buffer.length, at)).bytesRead; }),
  "handle.readv": () => withHandle((handle) => handle.readv([Buffer.alloc(size)], 0)),
  "handle.createReadStream": async () => drain((await open(file)).createReadStream()),
  "handle.readLines": async () => drain((await open(file)).readLines()),
  "createReadStream": () => drain(fs.createReadStream(file)),
  "readline": () => drain(createInterface({ input: fs.createReadStream(file) })),
  "工作线程": async () => { await once(new Worker(new URL(import.meta.url), { argv: [file, "once"] }), "exit"); },
  "fork 出来的子进程": async () => { await once(fork(new URL(import.meta.url), [file, "once"]), "exit"); },
};

if (!isMainThread || process.argv[3] === "once") fs.readFileSync(file);
else {
  const out = fs.openSync(process.env.ACTSPACE_READ_TRACE, "a");
  for (const [name, run] of Object.entries(cases)) {
    fs.writeSync(out, `${JSON.stringify({ case: name })}\n`);
    await run();
  }
  fs.closeSync(out);
}
