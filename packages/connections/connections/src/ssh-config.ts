import type { HostResult } from "@actspace/shared/host-protocol";
type SshHostEntry = HostResult<"hosts.sshHosts">[number];
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { SSH_ALIAS_PATTERN } from "@actspace/shared/host-protocol";

/** Read aliases without invoking SSH. Includes are processed in their textual order. */
export async function listSshHosts(home = homedir()): Promise<SshHostEntry[]> {
  const entries: SshHostEntry[] = [];
  const seen = new Set<string>();
  let aliases: string[] = [];
  let hostName: string | null = null;
  const finish = () => {
    for (const alias of aliases) {
      if (seen.has(alias)) continue;
      seen.add(alias);
      entries.push({ alias, hostName });
    }
    aliases = [];
    hostName = null;
  };
  const sshDir = join(home, ".ssh");
  const includePaths = async (input: string): Promise<string[]> => {
    const expanded = input === "~" ? home : input.startsWith("~/") ? join(home, input.slice(2)) : input;
    const path = resolve(sshDir, expanded);
    const name = basename(path);
    if (!/[*?]/.test(name)) return [path];
    const pattern = new RegExp(`^${name.split("").map(char => char === "*" ? ".*" : char === "?" ? "." : char.replace(/[\\^$+.[\]{}()|]/g, "\\$&")).join("")}$`);
    try {
      const files = await readdir(dirname(path), { withFileTypes: true });
      return files.filter(file => file.isFile() && pattern.test(file.name)).map(file => file.name).sort().map(file => join(dirname(path), file));
    } catch { return []; }
  };
  const read = async (path: string, depth: number): Promise<void> => {
    let text: string;
    try { text = await readFile(path, "utf8"); } catch { return; }
    for (const line of text.split(/\r?\n/)) {
      const match = /^([a-z]+)(?:\s*=\s*|\s+)(.*)$/i.exec(line.trim());
      if (!match) continue;
      const key = match[1]!.toLowerCase();
      const values = (match[2]!.match(/"[^"]*"|'[^']*'|[^\s#]+/g) ?? []).map(value => value.replace(/^(["'])(.*)\1$/, "$2"));
      if (key === "host" || key === "match") {
        finish();
        if (key === "host") aliases = values.filter(alias => SSH_ALIAS_PATTERN.test(alias));
      } else if (key === "hostname" && aliases.length > 0 && hostName === null && values.length > 0) {
        hostName = values[0]!;
      } else if (key === "include" && depth < 5) {
        for (const value of values) for (const included of await includePaths(value)) await read(included, depth + 1);
      }
    }
  };
  await read(join(sshDir, "config"), 0);
  finish();
  return entries;
}
