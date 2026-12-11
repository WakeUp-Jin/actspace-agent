// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { listSshHosts } from "../remote-hosts/ssh-config";

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });
async function fixture(files: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), "ssh-config-"));
  homes.push(home);
  for (const [path, text] of Object.entries(files)) {
    const target = join(home, ".ssh", path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  return home;
}

it("returns an empty list for missing or unreadable config", async () => {
  const home = await fixture();
  expect(await listSshHosts(home)).toEqual([]);
  await mkdir(join(home, ".ssh", "config"), { recursive: true });
  expect(await listSshHosts(home)).toEqual([]);
});

it("collects multiple literal aliases, skips patterns and invalid aliases, and keeps the first HostName", async () => {
  const home = await fixture({ config: `
# comment
Host a b "c" * wildcard? !excluded -bad bad/path
  HostName "example.org"
  HostName ignored.org
Host no-name
Host a
  HostName duplicate.org
` });
  expect(await listSshHosts(home)).toEqual([
    { alias: "a", hostName: "example.org" },
    { alias: "b", hostName: "example.org" },
    { alias: "c", hostName: "example.org" },
    { alias: "no-name", hostName: null },
  ]);
});

it("accepts equals syntax, case-insensitive keywords, and quoted values", async () => {
  const home = await fixture({ config: `hOsT='Box'
hOsTnAmE = 'example.org'
HOST = "Other"
HOSTNAME=other.org
` });
  expect(await listSshHosts(home)).toEqual([{ alias: "Box", hostName: "example.org" }, { alias: "Other", hostName: "other.org" }]);
});

it("ends Host sections at Match and ignores their HostName until the next Host", async () => {
  const home = await fixture({ config: `Match all
HostName ignored.org
Host before
Match host before
HostName also-ignored.org
Host after
HostName after.org
` });
  expect(await listSshHosts(home)).toEqual([{ alias: "before", hostName: null }, { alias: "after", hostName: "after.org" }]);
});

it("expands relative and home Includes in sorted order, even inside a Host section", async () => {
  const home = await fixture({
    config: `Host first
Include "parts/*.conf" ~/\.ssh/extra? missing
Host last
`,
    "parts/b.conf": "Host repeated b\nHostName b.org\n",
    "parts/a.conf": "Host a repeated\nHostName a.org\n",
    "parts/ignored.txt": "Host ignored\n",
    "extra1": "Host extra\n",
  });
  expect(await listSshHosts(home)).toEqual([
    { alias: "first", hostName: null },
    { alias: "a", hostName: "a.org" },
    { alias: "repeated", hostName: "a.org" },
    { alias: "b", hostName: "b.org" },
    { alias: "extra", hostName: null },
    { alias: "last", hostName: null },
  ]);
});

it("limits nested Includes to five levels and handles cycles", async () => {
  const files: Record<string, string> = { config: "Include level1 cycle\n", cycle: "Include cycle\nHost cycle\n" };
  for (let level = 1; level <= 6; level++) files[`level${level}`] = `Host box${level}\nInclude level${level + 1}\n`;
  const home = await fixture(files);
  expect((await listSshHosts(home)).map(entry => entry.alias)).toEqual(["box1", "box2", "box3", "box4", "box5", "cycle"]);
});
