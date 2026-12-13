import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function configureFixture(cli, root, baseUrl, key) {
  const config = join(root, "data", "host.json");
  const env = { ...process.env, HOME: join(root, "home"), ACTSPACE_HOME: join(root, "data") };
  if (!existsSync(config)) execFileSync(process.execPath, [cli, "host", "init", "--config", config], { env });
  execFileSync(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions",
    "--model", "fixture-main", "--base-url", baseUrl, "--key-stdin"], { env, input: key });
}
