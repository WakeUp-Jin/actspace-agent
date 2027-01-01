import { publicWorkspace } from "./workspace-policy.js";
import { installLocalServices } from "./local-services.js";
import { Transfers, readTextChunk } from "./transfers.js";
import { realpath, stat } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { requireService, serviceKey, provideService, type CordisContext } from "@actspace/cordis-adapter";
import { METHODS, install, type Registry } from "@actspace/host-methods";
import { HostError, HostRequestError, type HostParams } from "@actspace/shared/host-protocol";
import type { AppDataRoots } from "./app-paths.js";
import { resolveWorkspaceSelection, setWorkspaceHidden, createWorkspaceFolder } from "./workspace-registry-service.js";
import { isPathInside, registeredWorkspaceRoot } from "./workspace-access.js";
import {
  prepareExecutionContext,
  getWorkspaceGitContext,
  rollbackPreparedExecution,
} from "./workspace-git-context-service.js";
import {
  getWorkspaceEnvironment,
  createWorkspaceBranch,
  switchWorkspaceBranch,
  commitWorkspaceChanges,
  pushWorkspaceBranch,
  commitAndPushWorkspaceChanges,
} from "./workspace-environment-service.js";
import {
  readWorkspaceRegistry,
  resolveRegisteredWorkspaceSelection,
  type WorkspaceRegistryOptions,
} from "./workspace-registry-service.js";
import { createWorkspaceAccessDeps, resolveWorkspaceAccess, workspaceRegistryOptions } from "./workspace-access.js";
import { listWorkspaceMarkdownFiles, readWorkspaceFile, statWorkspaceFile } from "./workspace-fs-service.js";

export type WorkspaceOptions = {
  roots: AppDataRoots;
  published?: WorkspaceRegistryOptions["published"];
  local?: import("./local-services.js").LocalServices;
  listSessions(): Promise<readonly { workspaceRoot?: string | null }[]>;
};
export function createWorkspaceService(methods: Registry, options: WorkspaceOptions) {
  const roots = options.roots,
    registryOptions = workspaceRegistryOptions(roots);
  const profileReady = (published = options.published) => { registryOptions.published = published; };
  profileReady();
  const workspaceAccess = createWorkspaceAccessDeps(registryOptions, options.listSessions);
  const withWorkspaceAccess = async <T extends { workspaceRoot?: string }>(input: T): Promise<T> => ({
    ...input,
    workspaceRoot: await resolveWorkspaceAccess(
      { workspaceRoot: input?.workspaceRoot ?? options.roots.defaultWorkspaceRoot },
      workspaceAccess,
    ),
  });
  const root = (p: { workspaceRoot?: string }) =>
    registeredWorkspaceRoot(registryOptions, p.workspaceRoot ?? roots.defaultWorkspaceRoot);
  const optional = { "workspaceRoot?": "s" } as const;
  const file = { ...optional, relativePath: "s" } as const;
  const branch = { ...optional, branchName: "s" } as const;
  const commit = { ...optional, "branchName?": "s", "message?": "text", "includeUnstagedChanges?": "b" } as const;
  const writes = new Transfers();
  const remove = install(methods, (on) => {
    on("workspaces.list", {}, () => readWorkspaceRegistry(registryOptions));
    on("workspaces.register", { workspaceRoot: "s" }, async (p) => {
      if (!isAbsolute(p.workspaceRoot)) throw new HostRequestError("Workspace root must be absolute");
      const path = await realpath(p.workspaceRoot).catch(() => undefined);
      if (!path || !(await stat(path)).isDirectory()) throw new HostRequestError("Workspace must be a directory");
      await publicWorkspace(roots.dataRoot, path);
      const result = await resolveWorkspaceSelection(registryOptions, { workspaceRoot: path });
      if (!result.ok) throw new HostRequestError(result.error);
      return { workspaceRoot: result.workspaceRoot };
    });
    on("workspaces.resolvePath", { ...optional, "workspaceId?": "s", "relativePath?": "s" }, async (p) => {
      if ("workspaceId" in p && Object.keys(p).length !== 1) throw new HostRequestError("Ambiguous workspace");
      const selected = await resolveRegisteredWorkspaceSelection(registryOptions, p);
      // 会话自己的目录（如 worktree）不在登记表里，和读文件用同一条规则。
      const allowed = selected.ok
        ? selected.workspaceRoot
        : "workspaceRoot" in p && p.workspaceRoot
          ? await resolveWorkspaceAccess({ workspaceRoot: p.workspaceRoot }, workspaceAccess).catch(() => null)
          : null;
      if (!allowed) throw new HostError("FORBIDDEN", selected.ok ? "Workspace is not available" : selected.error);
      const base = await realpath(allowed);
      const path = await realpath(resolve(base, "relativePath" in p ? (p.relativePath ?? ".") : "."));
      if (path !== base && !isPathInside(base, path)) throw new HostError("FORBIDDEN", "Outside workspace");
      return { path };
    });
    on("workspaces.setVisibility", { workspaceId: "s", hidden: "b" }, (p) =>
      setWorkspaceHidden(registryOptions, p.workspaceId, p.hidden),
    );
    on("workspaces.getGitContext", optional, async (p) =>
      getWorkspaceGitContext(
        await resolveWorkspaceAccess({ workspaceRoot: p.workspaceRoot ?? roots.workspaceRoot }, workspaceAccess),
      ),
    );
    on("workspaces.createFolder", { parentRoot: "s", name: "s" }, async (p) =>
      createWorkspaceFolder(registryOptions, {
        ...p,
        parentRoot: await resolveWorkspaceAccess({ workspaceRoot: p.parentRoot }, workspaceAccess),
      }),
    );
    on("workspaces.listMarkdownFiles", { workspaceRoot: "s", "expanded?": "b" }, async (p) =>
      listWorkspaceMarkdownFiles((await withWorkspaceAccess(p)).workspaceRoot, undefined, { expanded: p.expanded }),
    );
    on("workspaces.readFile", file, async (p) => readWorkspaceFile(await withWorkspaceAccess(p), roots));
    on("workspaces.statFile", file, async (p) => statWorkspaceFile(await withWorkspaceAccess(p), roots));
    const target = { workspaceRoot: "s", relativePath: "s" } as const;
    on("workspaces.readTextChunk", { ...file, offset: "n", length: "n" }, async (p) =>
      readTextChunk((await withWorkspaceAccess(p)).workspaceRoot!, p),
    );
    on("workspaces.beginMarkdownWrite", { ...target, size: "n", sha256: "s" }, async (p, c) =>
      writes.begin(await withWorkspaceAccess(p), c),
    );
    on("workspaces.writeMarkdownChunk", { writeId: "s", offset: "n", data: "text", sha256: "s" }, (p, c) =>
      writes.chunk(p, c),
    );
    on("workspaces.abortMarkdownWrite", { writeId: "s" }, (p, c) => writes.abort(p.writeId, c));
    on("workspaces.writeMarkdownFile", { ...target, "content?": "text", "writeId?": "s" }, async (p, c) =>
      writes.save(await withWorkspaceAccess(p), c),
    );
    on("workspaces.getEnvironment", optional, async (p) =>
      getWorkspaceEnvironment(await withWorkspaceAccess(p), roots),
    );
    on("workspaces.createBranch", branch, async (p) =>
      createWorkspaceBranch({ ...p, workspaceRoot: await root(p) }, roots),
    );
    on("workspaces.switchBranch", branch, async (p) =>
      switchWorkspaceBranch({ ...p, workspaceRoot: await root(p) }, roots),
    );
    on("workspaces.commit", commit, async (p) => commitWorkspaceChanges({ ...p, workspaceRoot: await root(p) }, roots));
    on("workspaces.push", { ...optional, "remote?": "s" }, async (p) =>
      pushWorkspaceBranch({ ...p, workspaceRoot: await root(p) }, roots),
    );
    on("workspaces.commitAndPush", { ...commit, "remote?": "s" }, async (p) =>
      commitAndPushWorkspaceChanges({ ...p, workspaceRoot: await root(p) }, roots),
    );
  });
  const offReady = methods.onProfileReady?.(profileReady);
  return {
    profileReady,
    async prepare(input: HostParams<"sessions.create">) {
      const selected = await resolveRegisteredWorkspaceSelection(
        registryOptions,
        input.workspaceId || input.workspaceRoot ? input : { workspaceRoot: roots.defaultWorkspaceRoot },
      );
      if (!selected.ok) throw new HostError("FORBIDDEN", selected.error);
      const result = await prepareExecutionContext(
        {
          sourceWorkspaceRoot: selected.workspaceRoot,
          workspaceId: selected.workspaceId,
          runLocation: input.runLocation ?? "this_mac",
          branch: input.branch,
        },
        roots,
      );
      if (!result.ok) throw new HostRequestError(result.message);
      return { ...result, rollback: () => rollbackPreparedExecution(result.rollback) };
    },
    resolve: (workspaceRoot?: string) =>
      resolveWorkspaceAccess({ workspaceRoot: workspaceRoot ?? roots.defaultWorkspaceRoot }, workspaceAccess),
    registered: (workspaceRoot: string) =>
      resolveWorkspaceAccess({ workspaceRoot }, workspaceAccess).then(
        () => true,
        () => false,
      ),
    dispose() {
      offReady?.();
      writes.dispose();
      remove();
    },
  };
}
export const WORKSPACE = serviceKey<ReturnType<typeof createWorkspaceService>>("workspace.service");
export const WORKSPACE_OPTIONS = serviceKey<WorkspaceOptions>("actspace.host.workspace");
export function apply(ctx: CordisContext) {
  const registry = requireService(ctx, serviceKey<Registry>(METHODS), "Workspace");
  const options = requireService(ctx, WORKSPACE_OPTIONS, "Workspace");
  const service = createWorkspaceService(registry, options);
  ctx.effect?.(() => () => service.dispose(), "workspace");
  provideService(ctx, WORKSPACE, service);
  installLocalServices(ctx, registry, options, service.resolve);
}
export { createHostWorktreePort } from "./workspace-git-context-service.js";
