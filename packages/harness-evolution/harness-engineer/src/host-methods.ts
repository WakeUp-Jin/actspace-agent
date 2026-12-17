import { DEFAULT_AGENT_ID, evaluationHarborInstallProblem, evaluationProviderConnectProblem, evaluationProviderProblem } from "@actspace/shared";
import { choice, install, type Registry } from "@actspace/host-methods";
import type { HarnessEvolution } from "./service.js";
import { HostError, HostRequestError } from "@actspace/shared/host-protocol";

export function registerEvolutionMethods(registry: Registry, service: HarnessEvolution) {
  if (registry.evolution) service.bindSettings(registry.evolution);
  const filter = { "agentId?": "s" } as const;
  const remove = install(registry, (on) => {
    on("harnessEvolution.overview", filter, (p) =>
      service.overview(p.agentId && p.agentId !== DEFAULT_AGENT_ID ? p : undefined),
    );
    on("harnessEvolution.listEdits", filter, async (p) => [
      ...(await service.listEdits(p.agentId && p.agentId !== DEFAULT_AGENT_ID ? p : undefined)),
    ]);
    on("harnessEvolution.getEdit", { editId: "s" }, async (p) => (await service.getEdit(p.editId)) ?? null);
    on(
      "harnessEvolution.decide",
      { id: "s", decision: choice("approve", "reject"), "reason?": "text", "agentName?": "s" },
      (p) => service.decide(p.id, p.decision, p.reason, p.agentName),
    );
    on("harnessEvolution.retry", { editId: "s" }, (p) => service.retry(p.editId));
    on("harnessEvolution.history", filter, async (p) => [
      ...(await service.history(p.agentId && p.agentId !== DEFAULT_AGENT_ID ? p : undefined)),
    ]);
    on("harnessEvolution.runNow", {}, () => service.runNow());
    on("harnessEvolution.stop", {}, async () => {
      await service.stop();
      return null;
    });
    on("harnessEvolution.lastRunSession", {}, async () => (await service.lastRunSession()) ?? null);
    on("harnessEvolution.getSettings", {}, () => service.getSettings());
    on("harnessEvolution.setSettings", { "schedule?": "o", "evaluation?": "o" }, ({ expectedRevision, ...patch }) => {
      if (!registry.evolution) throw new HostError("MISSING_CAPABILITY", "自进化设置服务不可用");
      return service.setSettings(patch);
    });
    on("harnessEvolution.checkEnvironment", {}, () => service.checkEnvironment());
    const provider = { provider: choice("modal", "daytona") };
    const checked = <T>(problem: string | undefined, run: () => T): T => {
      if (problem) throw new HostRequestError(`Invalid parameters: ${problem}`);
      return run();
    };
    // 代理地址可以是空串（算没填），长度上限和格式由 `evaluationHarborInstallProblem` 管。
    on("harnessEvolution.installHarbor", { "proxyUrl?": "text" }, (p) =>
      checked(evaluationHarborInstallProblem(p), () => service.installHarbor(p)),
    );
    // 值可以是空串（沿用已保存的，或恢复默认地址），长度上限由 `evaluationProviderConnectProblem` 管，所以这里用 `text`。
    on(
      "harnessEvolution.connectEvaluationProvider",
      { ...provider, "tokenId?": "text", "tokenSecret?": "text", "apiKey?": "text", "apiUrl?": "text" },
      (p) => checked(evaluationProviderConnectProblem(p), () => service.connectEvaluationProvider(p)),
    );
    on("harnessEvolution.disconnectEvaluationProvider", provider, (p) =>
      checked(evaluationProviderProblem(p), () => service.disconnectEvaluationProvider(p.provider)),
    );
  });
  const off = service.subscribe((payload) => registry.publish({ kind: "harnessEvolutionChanged", payload }));
  return () => {
    off();
    remove();
  };
}
