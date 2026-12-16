/** The settings list and runtime discovery must accept the same local files. */
export function isSkillFile(name: string): boolean {
  return name === "SKILL.md" || (process.platform === "win32" && name.toLowerCase() === "skill.md");
}

export function readSkillHeader(text: string, path: string) {
  const match = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (match === null) return null;
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, ""));
  }
  const id = fields.get("id") ?? fields.get("name") ?? path.split(/[\\/]/).at(-2) ?? "skill";
  const name = fields.get("name") ?? id;
  const description = fields.get("description") ?? "";
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || description.length === 0 || description.length > 1024) return null;
  return { id, name, description, body: match[2], base: fields.get("base") };
}
