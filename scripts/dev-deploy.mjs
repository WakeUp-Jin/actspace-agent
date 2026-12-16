import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const usage = "Usage: node scripts/dev-deploy.mjs agent <ssh-alias> [--skip-build]\n       node scripts/dev-deploy.mjs web <ssh-alias> [--port 4318] [--skip-build]";
function parse(args) {
  const [mode, alias, ...flags] = args;
  if (!["agent", "web"].includes(mode) || !alias || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(alias)) throw new Error(usage);
  let skipBuild = false, port = 4318, portSet = false;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === "--skip-build" && !skipBuild) skipBuild = true;
    else if (mode === "web" && flags[i] === "--port" && !portSet && /^\d+$/.test(flags[i + 1] ?? "")) {
      port = Number(flags[++i]); portSet = true;
      if (port < 1 || port > 65535) throw new Error(usage);
    } else throw new Error(usage);
  }
  return { mode, alias, skipBuild, port };
}
function run(step, command, args, capture = false) {
  // Like desktop-dev, reuse the invoking pnpm entry on Windows. A .cmd
  // shim cannot be spawned directly, and no shell is needed for these args.
  if (process.platform === "win32" && command === "pnpm" && process.env.npm_execpath) {
    command = process.execPath;
    args = [process.env.npm_execpath, ...args];
  }
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit" });
  if (result.error || result.status !== 0) throw new Error(`${step} failed${result.error ? `: ${result.error.message}` : ` (exit ${result.status})`}`);
  return result.stdout ?? "";
}
function sshHostName(step, alias) {
  const config = run(step, "ssh", ["-G", alias], true);
  const host = /^hostname\s+(\S+)$/mi.exec(config)?.[1];
  if (!host) throw new Error(`${step}: ssh -G returned no HostName`);
  return host;
}
let options;
try { options = parse(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exit(2); }
try {
  const { mode, alias, skipBuild, port } = options;
  if (!skipBuild) run(`${mode} build`, "pnpm", [mode === "agent" ? "release:agent-cli" : "build:web"]);
  if (mode === "agent") {
    const archives = readdirSync(resolve(root, "dist/agent-cli-release")).filter(name => /^agent-cli-(?:linux-(?:x64|arm64)-)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tgz$/.test(name)).sort();
    const main = archives.filter(name => /^agent-cli-\d/.test(name));
    if (main.length !== 1 || archives.length !== 3 || !["x64", "arm64"].every(arch => archives.includes(main[0].replace("agent-cli-", `agent-cli-linux-${arch}-`)))) throw new Error("agent archives: expected one main archive and its two matching platform archives");
    const host = sshHostName("agent address", alias);
    if (!/^[0-9A-Za-z.:_-]+$/.test(host)) throw new Error("agent address: unsupported HostName");
    run("agent prepare", "ssh", [alias, "rm -rf ~/actspace-dev && mkdir -p ~/actspace-dev"]);
    run("agent upload", "scp", [...archives.map(name => `dist/agent-cli-release/${name}`), "scripts/agent-cli/install.sh", `${alias}:actspace-dev/`]);
    run("agent install", "ssh", [alias, `ACTSPACE_PACKAGE_DIR=~/actspace-dev ACTSPACE_PAIR_ADDRESS=${host} ACTSPACE_SSH_ALIAS=${alias} sh ~/actspace-dev/install.sh`]);
  } else {
    run("web linger check", "ssh", [alias, 'if [ "$(loginctl show-user "$(id -un)" -p Linger)" != Linger=yes ]; then echo "Run: sudo loginctl enable-linger $(id -un)" >&2; exit 1; fi']);
    run("web prepare", "ssh", [alias, "rm -rf ~/actspace-web && mkdir -p ~/actspace-web"]);
    run("web upload", "scp", ["-r", "apps/web/dist/.", `${alias}:actspace-web/`]);
    // 静态服务带 SPA 回退：会话地址直接打开或刷新时返回 index.html（plain http.server 会 404）。
    run("web server upload", "scp", ["scripts/web-static-server.py", `${alias}:actspace-web-server.py`]);
    const unit = `[Unit]\nDescription=ActSpace Web development server\nAfter=network-online.target\n\n[Service]\nExecStart=/usr/bin/python3 %h/actspace-web-server.py %h/actspace-web ${port}\nRestart=on-failure\n\n[Install]\nWantedBy=default.target\n`;
    run("web service", "ssh", [alias, `mkdir -p ~/.config/systemd/user && cat > ~/.config/systemd/user/actspace-web-dev.service <<'UNIT'\n${unit}UNIT\nsystemctl --user daemon-reload && systemctl --user enable --now actspace-web-dev && systemctl --user restart actspace-web-dev`]);
    const host = sshHostName("web address", alias);
    console.log(`http://${host.includes(":") ? `[${host}]` : host}:${port}/`);
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
