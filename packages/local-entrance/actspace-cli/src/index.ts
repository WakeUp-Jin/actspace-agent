import { createConnection } from "node:net";

const USAGE = {
  root: "actspace space <message|board|present> | --skill | --version",
  message: "actspace space message --to <成员> [--to <成员>…] [<正文>|-]",
  board: "actspace space board [--under <任务编号> [--depth 1-3]] [--task <任务编号>] [--assignee <成员>] [--status <状态>] [--limit <条数>] [--cursor <游标>] [--section tasks|notices|all]",
  "update-task": "actspace space board update-task <任务编号> [--status <状态>] [--note <进展>]",
  "post-notice": "actspace space board post-notice [<正文>|-]",
  "withdraw-notice": "actspace space board withdraw-notice <通知编号>",
  present: "actspace space present <文件> [--description <说明>]",
};
class UsageError extends Error {}
type Command = { method: string; params: Record<string, unknown> };
export async function parseCommand(argv: string[], stdin: () => Promise<string>): Promise<Command> {
  let kind: keyof typeof USAGE = "root";
  if (argv[0] === "--skill" && argv.length === 1) return { method: "meta.skill", params: {} };
  if (argv[0] !== "space") throw new UsageError(USAGE.root);
  const args = argv.slice(2);
  if (argv[1] === "message" || argv[1] === "present") kind = argv[1];
  else if (argv[1] === "board") {
    kind = "board";
    if (args[0] && !args[0].startsWith("--")) {
      const op = args.shift()!;
      if (op !== "update-task" && op !== "post-notice" && op !== "withdraw-notice") throw new UsageError(USAGE.board);
      kind = op;
    }
  } else throw new UsageError(USAGE.root);
  const fail = (): never => { throw new UsageError(USAGE[kind]); };
  const allowed: Record<string, string[]> = { message: ["to"], present: ["description"], board: ["section", "assignee", "status", "under", "depth", "task", "limit", "cursor"], "update-task": ["status", "note"], "post-notice": [], "withdraw-notice": [] };
  const params: Record<string, unknown> = {}, positional: string[] = [];
  let flags = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (flags && arg === "--") { flags = false; continue; }
    if (flags && arg.startsWith("--")) {
      const key = arg.slice(2), value = args[++i];
      if (!allowed[kind]!.includes(key) || value === undefined || value.startsWith("--") || value === "") fail();
      if (key === "to") params.to ??= [];
      if (key === "to") (params.to as string[]).push(value!);
      else { if (params[key] !== undefined) fail(); params[key] = value; }
    } else positional.push(arg);
  }
  if (positional.length > 1) fail();
  if (kind === "board") {
    if (positional.length || (params.section !== undefined && !["tasks", "notices", "all"].includes(params.section as string))) fail();
    for (const key of ["depth", "limit"]) {
      if (params[key] === undefined) continue;
      if (!/^[1-9]\d{0,3}$/.test(params[key] as string)) fail();
      params[key] = Number(params[key]);
    }
    if (params.task !== undefined) { params.taskId = params.task; delete params.task; }
  } else if (kind === "message" || kind === "post-notice") {
    if (kind === "message" && !(params.to as string[] | undefined)?.length) fail();
    params.text = positional[0] === undefined || positional[0] === "-" ? await stdin() : positional[0];
    if (!(params.text as string).trim()) fail();
  } else {
    if (!positional[0]) fail();
    params[kind === "present" ? "path" : kind === "update-task" ? "taskId" : "noticeId"] = positional[0];
  }
  // 待派（planned）只能拿来查：成员不能把任务改成待派。
  if (params.status !== undefined && ![...(kind === "board" ? ["planned"] : []), "assigned", "in-progress", "done", "blocked", "cancelled"].includes(params.status as string)) fail();
  return { method: kind === "message" || kind === "present" ? `space.${kind}` : kind === "board" ? "space.board.read" : `space.board.${kind}`, params };
}
export function request(address: string, command: Command, token?: string): Promise<{ ok: boolean; result?: unknown; error?: { code: string; message: string } }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(address);
    socket.setEncoding("utf8");
    let buffer = "", settled = false;
    const fail = (error: Error) => { if (!settled) { settled = true; socket.destroy(); reject(error); } };
    socket.on("error", fail);
    socket.setTimeout(30_000, () => fail(new Error("Entrance timeout")));
    socket.on("connect", () => socket.write(`${JSON.stringify({ id: 1, ...command, ...(token === undefined ? {} : { token }) })}\n`));
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const end = buffer.indexOf("\n");
      if (end === -1) return;
      try {
        const result = JSON.parse(buffer.slice(0, end));
        if (result.id !== 1 || typeof result.ok !== "boolean") throw new Error("Bad entrance response");
        settled = true; socket.destroy(); resolve(result);
      } catch (error) { fail(error as Error); }
    });
    socket.on("close", () => { if (!settled) fail(new Error("Entrance closed")); });
  });
}
/** 沙箱挡套接字时（Codex 的 workspace-write 会，EPERM）明说原因和办法，让引擎第一次重试就知道要放开权限。 */
export function connectFailureMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "EPERM" || code === "EACCES"
    ? "连不上 ActSpace：本机套接字被沙箱拦住了（" + code + "）。请在沙箱外重试同一条命令（申请放开沙箱权限，不要改命令）"
    : "连不上 ActSpace，它可能没在运行";
}
export async function main(argv = process.argv.slice(2)): Promise<number> {
  if (argv[0] === "--version" && argv.length === 1) { console.log("0.1.0"); return 0; }
  let command: Command;
  try {
    command = await parseCommand(argv, async () => {
      process.stdin.setEncoding("utf8");
      let text = "";
      for await (const chunk of process.stdin) text += chunk;
      return text;
    });
  } catch (error) { console.error((error as Error).message); return 2; }
  try {
    const address = process.env.ACTSPACE_ENTRANCE;
    if (!address) throw new Error("No entrance");
    const response = await request(address, command, process.env.ACTSPACE_TOKEN);
    if (!response.ok) { console.error(`${response.error?.code}: ${response.error?.message}`); return 1; }
    console.log(JSON.stringify(response.result));
    return 0;
  } catch (error) { console.error(connectFailureMessage(error)); return 3; }
}
