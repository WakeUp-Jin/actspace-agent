import { randomUUID } from "node:crypto";

import { ToolRegistrationLeaseOwner } from "./activation-lease.js";
import { normalizeToolDefinition, type NormalizedToolDefinition, type ToolDefinition } from "./definition.js";
import type { ToolExecutor } from "./executor.js";
import type { ToolPolicyHostPort } from "./host-ports.js";
import { ToolRuntimeError } from "./errors.js";
import type { ToolPermissionContract } from "./permission/types.js";

export type ToolExecutorRegistration = {
  readonly definition: ToolDefinition;
  readonly executor: ToolExecutor;
  readonly permission?: ToolPermissionContract;
  /** Synchronous and O(1). `false`, or a throw, hides the tool from `listDefinitions()`; `capture()` is unaffected. */
  readonly visible?: () => boolean;
};

export type CapturedToolRegistration = {
  readonly registrationId: string;
  readonly definition: NormalizedToolDefinition;
  readonly executor: ToolExecutor;
  readonly permission: ToolPermissionContract;
  readonly leaseOwner: ToolRegistrationLeaseOwner;
  readonly visible?: () => boolean;
};

export class ToolRegistrationHandle {
  constructor(
    readonly registration: CapturedToolRegistration,
    private readonly unregister: () => void,
  ) {}

  beginDrain(): void {
    this.registration.leaseOwner.beginDrain();
    this.unregister();
  }

  async dispose(timeoutMs?: number): Promise<void> {
    this.beginDrain();
    await this.registration.leaseOwner.dispose(timeoutMs);
  }
}

export class ToolRegistry {
  constructor(readonly texts?: import("@actspace/shared").ContextTextsService, private readonly policy?: ToolPolicyHostPort) {}
  readonly #byName = new Map<string, CapturedToolRegistration>();
  readonly #listeners = new Set<() => void>();

  /**
   * Called after a tool is registered or unregistered (a plugin loaded or unloaded, including an
   * in-place replacement during a turn). Returns the unsubscribe function. Listener errors are ignored.
   */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  register(input: ToolExecutorRegistration): ToolRegistrationHandle {
    const definition = normalizeToolDefinition(input.definition);
    if (this.#byName.has(definition.name)) throw conflict(`Duplicate tool name ${definition.name}.`);
    const registrationId = randomUUID();
    const registration: CapturedToolRegistration = Object.freeze({
      registrationId,
      definition,
      executor: input.executor,
      permission: input.permission ?? ALLOW_ALL_PERMISSION,
      leaseOwner: new ToolRegistrationLeaseOwner(registrationId),
      ...(input.visible === undefined ? {} : { visible: input.visible }),
    });
    const removeTexts: Array<() => void> = [];
    if (this.texts) {
      const addText = (id: string, text: string) => removeTexts.push(this.texts!.register({ id, text, variables: [], resident: true, owner: { kind: "builtin", pluginId: definition.pluginId } }));
      addText(`tool/${definition.name}/description`, definition.description);
      registerParameterTexts(definition.inputSchema, `tool/${definition.name}/params`, addText);
    }
    this.#byName.set(definition.name, registration);
    this.#changed();
    let registered = true;
    return new ToolRegistrationHandle(registration, () => {
      if (!registered) return;
      registered = false;
      for (const remove of removeTexts) remove();
      if (this.#byName.get(definition.name) === registration) { this.#byName.delete(definition.name); this.#changed(); }
    });
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch { /* a listener never affects registration */ }
    }
  }

  /** At most two in-memory lookups per tool, independent of Session length. */
  isDisabled(name: string): boolean {
    if (!this.policy) return false;
    return this.policy.isDisabled(name) || (name.startsWith("browser_") && this.policy.isDisabled("browser"));
  }

  capture(name: string): CapturedToolRegistration {
    const registration = this.#byName.get(name);
    if (registration === undefined || registration.leaseOwner.state !== "active" || this.isDisabled(name)) {
      throw new ToolRuntimeError({ code: "TOOL_NOT_FOUND", message: `Tool ${name} is not active.`, retryable: false, phase: "prepare" });
    }
    return registration;
  }

  /** Scope ownership lasts for the Run. Bind all registrations so a setting can change on the next step. */
  listRegisteredDefinitions(): readonly NormalizedToolDefinition[] {
    return Object.freeze(Array.from(this.#byName.values(), item => item.definition));
  }

  listDefinitions(): readonly NormalizedToolDefinition[] {
    const definitions: NormalizedToolDefinition[] = [];
    for (const item of this.#byName.values()) if (!this.isDisabled(item.definition.name) && isVisible(item)) definitions.push(item.definition);
    return Object.freeze(definitions.sort((left, right) => left.name.localeCompare(right.name)));
  }
}

function isVisible(registration: CapturedToolRegistration): boolean {
  if (registration.visible === undefined) return true;
  try { return registration.visible() === true; } catch { return false; }
}

const ALLOW_ALL_PERMISSION: ToolPermissionContract = Object.freeze({
  extractResources: () => [],
  evaluate: () => ({ kind: "allow" as const }),
});

function conflict(message: string): ToolRuntimeError {
  return new ToolRuntimeError({ code: "TOOL_REGISTRATION_CONFLICT", message, retryable: false, phase: "prepare" });
}

/** The dot path is shared with the engine: array items keep their parent path. */
function registerParameterTexts(schema: Readonly<Record<string, unknown>>, prefix: string, add: (id: string, text: string) => void, path = ""): void {
  if (path && typeof schema.description === "string") add(`${prefix}/${path}`, schema.description);
  if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
    for (const [name, value] of Object.entries(schema.properties)) if (value && typeof value === "object" && !Array.isArray(value)) registerParameterTexts(value as Record<string, unknown>, prefix, add, path ? `${path}.${name}` : name);
  }
  if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) registerParameterTexts(schema.items as Record<string, unknown>, prefix, add, path);
}
