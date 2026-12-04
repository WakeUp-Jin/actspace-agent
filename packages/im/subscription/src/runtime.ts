import type { SourceConfiguration, SourceHealth, SourceHost, SourceRegistration, SourceStateStore, SourceReceiveResult, ExternalEvent, Unsubscribe } from "@actspace/shared";

/** One runtime per kind, so account-sharing subscriptions never create duplicate platform connections. */
export class SourceRuntime {
  configuration: SourceConfiguration = { accounts: [], subscriptions: [] };
  readonly listeners = new Set<() => void>();
  #controller?: AbortController;
  #retry?: ReturnType<typeof setTimeout>;
  #attempt = 0;
  #disposed = false;
  #tasks = new Set<Promise<void>>();
  constructor(
    readonly registration: SourceRegistration,
    private readonly state: SourceStateStore,
    private readonly receive: (event: ExternalEvent) => Promise<SourceReceiveResult>,
    private readonly report: (health: SourceHealth) => void,
    private readonly failure: () => string,
  ) {}

  update(configuration: SourceConfiguration): void {
    this.configuration = configuration;
    if (!configuration.subscriptions.length) { this.stop(); return; }
    if (!this.#controller && !this.#retry) this.#start();
    else for (const listener of this.listeners) { try { listener(); } catch { this.report({ state: "error", reason: this.failure() }); } }
  }

  #start(): void {
    if (this.#disposed || !this.configuration.subscriptions.length) return;
    const controller = new AbortController();
    this.#controller = controller;
    this.report({ state: "connecting" });
    const host: SourceHost = {
      receive: event => controller.signal.aborted ? Promise.resolve("filtered") : this.receive(event),
      state: this.state,
      report: health => {
        if (controller.signal.aborted) return;
        if (health.state === "connected") this.#attempt = 0;
        this.report(health);
        if (health.state === "error" && !health.accountId && !health.subscriptionId) this.#scheduleRetry(controller);
      },
      configuration: () => this.configuration,
      onConfigurationChange: (listener): Unsubscribe => { this.listeners.add(listener); return () => this.listeners.delete(listener); },
    };
    // Wait for aborted connection cleanup before a replacement binds sockets or reconnects an account.
    const previous = [...this.#tasks];
    const task = Promise.allSettled(previous).then(() => {
      if (!controller.signal.aborted) return this.registration.plugin.start(host, controller.signal);
    }).catch(() => {
      if (!controller.signal.aborted) {
        this.report({ state: "error", reason: this.failure() });
        this.#scheduleRetry(controller);
      }
    });
    this.#tasks.add(task);
    void task.finally(() => this.#tasks.delete(task));
  }

  #scheduleRetry(controller: AbortController): void {
    if (this.#disposed || this.#retry || controller !== this.#controller) return;
    controller.abort();
    this.#controller = undefined;
    this.listeners.clear();
    // Bound source reconnect frequency; replies have their separate, finite retry policy.
    const delay = this.#attempt++ === 0 ? 5_000 : 300_000;
    this.#retry = setTimeout(() => { this.#retry = undefined; this.#start(); }, delay);
    this.#retry.unref();
  }

  stop(): void {
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#controller?.abort();
    this.#controller = undefined;
    this.listeners.clear();
  }
  async dispose(): Promise<void> {
    this.#disposed = true;
    this.stop();
    await Promise.allSettled(this.#tasks);
  }
}
