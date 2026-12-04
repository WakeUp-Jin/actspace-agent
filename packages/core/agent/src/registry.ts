import type { AgentHandle } from "./agent.js";
import { AgentRuntimeError } from "./errors.js";
import { Service } from "@actspace/cordis-adapter";
import type { CordisServiceContext } from "@actspace/cordis-adapter";
import { AGENT_REGISTRY_SERVICE } from "./service-keys.js";

export type AgentPublishOptions = {
  /** The Harness whose copy of the publishing plugin registered this Agent. Instances stay in one table; this only records where each came from. */
  readonly harnessId?: string;
};

export class AgentRegistry {
  readonly #agents = new Map<string, AgentHandle>();
  readonly #harnesses = new Map<string, string>();
  publish(agent: AgentHandle, options: AgentPublishOptions = {}): () => void {
    if (this.#agents.has(agent.agentId)) throw new AgentRuntimeError("AGENT_CONFLICT", `Agent ${agent.agentId} already exists.`);
    this.#agents.set(agent.agentId, agent);
    if (options.harnessId !== undefined) this.#harnesses.set(agent.agentId, options.harnessId);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (this.#agents.get(agent.agentId) === agent) { this.#agents.delete(agent.agentId); this.#harnesses.delete(agent.agentId); }
    };
  }
  /** The Harness that published the Agent, or `undefined` when it was published without one (Host code, older plugins). */
  harnessOf(agentId: string): string | undefined { return this.#harnesses.get(agentId); }
  get(agentId: string): AgentHandle { const agent = this.#agents.get(agentId); if (agent === undefined) throw new AgentRuntimeError("AGENT_NOT_FOUND", `Agent ${agentId} is not published.`); return agent; }
  list(): readonly AgentHandle[] { return Object.freeze([...this.#agents.values()].sort((a, b) => a.agentId.localeCompare(b.agentId))); }
}

/** `AgentRegistry` 的公开成员。`agent.registry` 下注册的是包装服务，取用方的参数写这个类型。 */
export type AgentRegistryContract = Pick<AgentRegistry, keyof AgentRegistry>;

/** Cordis owner for published Agent subjects and their scope/inbox handles. */
export class AgentRegistryService extends Service implements AgentRegistryContract {
  static inject = Object.freeze([]);
  static Config = {
    "~standard": {
      version: 1,
      vendor: "actspace",
      validate(value: unknown) {
        if (value === undefined || (value !== null && typeof value === "object" && !Array.isArray(value))) return { value: value ?? {} };
        return { issues: [{ message: "Agent registry config must be an object." }] };
      },
    },
  };

  readonly registry: AgentRegistry;

  constructor(ctx: CordisServiceContext) {
    super(ctx, AGENT_REGISTRY_SERVICE.id);
    this.registry = new AgentRegistry();
  }

  publish(agent: AgentHandle, options?: AgentPublishOptions): () => void { return this.registry.publish(agent, options); }
  harnessOf(agentId: string): string | undefined { return this.registry.harnessOf(agentId); }
  get(agentId: string): AgentHandle { return this.registry.get(agentId); }
  list(): readonly AgentHandle[] { return this.registry.list(); }
}
