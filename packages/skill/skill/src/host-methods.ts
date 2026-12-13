import { install, type Registry } from "@actspace/host-methods";
import {
  listFixedRendererSkills,
  installFixedRendererSkill,
  uninstallFixedRendererSkill,
} from "./fixed-renderer-skills.js";
type SkillOptions = Omit<Parameters<typeof listFixedRendererSkills>[0], "workspaceRoot"> & {
  resolve(root?: string): Promise<string>;
};
export function registerSkillMethods(registry: Registry, options: SkillOptions) {
  return install(registry, (on) => {
    on("skills.list", { "workspaceRoot?": "s" }, async (p) =>
      listFixedRendererSkills({ ...options, workspaceRoot: await options.resolve(p.workspaceRoot) }),
    );
    on("skills.install", { path: "s" }, (p) => installFixedRendererSkill(options.dataRoot, p.path));
    on("skills.uninstall", { directory: "s" }, (p) => uninstallFixedRendererSkill(options.dataRoot, p.directory));
  });
}
