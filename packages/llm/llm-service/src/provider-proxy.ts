type ProviderFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type ProxyDispatcher = { close(): Promise<void> };
type ProxyEntry = { readonly dispatcher: ProxyDispatcher; readonly fetch: ProviderFetch };
type UndiciModule = {
  readonly ProxyAgent: new (url: string) => ProxyDispatcher;
  readonly fetch: (input: unknown, init?: Record<string, unknown>) => Promise<Response>;
};

export type ProviderProxyPoolLoader = () => Promise<UndiciModule>;

export class ProviderProxyError extends Error {
  override readonly name = "ProviderProxyError" as const;
  constructor(options?: { readonly cause?: unknown }) {
    super("Provider proxy connection failed.", options);
  }
}

/** Recognizes a `ProviderProxyError` by shape, not class identity (see `isLlmRuntimeError`). */
export function isProviderProxyError(value: unknown): value is ProviderProxyError {
  return value !== null && typeof value === "object" && (value as { readonly name?: unknown }).name === "ProviderProxyError";
}

export class ProviderProxyPool {
  readonly #entries = new Map<string, Promise<ProxyEntry>>();
  constructor(private readonly load: ProviderProxyPoolLoader = loadUndici) {}

  async getFetch(rawUrl: string): Promise<ProviderFetch> {
    const url = normalizeProviderProxyUrl(rawUrl);
    let entry = this.#entries.get(url);
    if (!entry) {
      // Publish the pending load before yielding so concurrent probes and disposal see it.
      entry = this.#create(url);
      this.#entries.set(url, entry);
      void entry.catch(() => {
        if (this.#entries.get(url) === entry) this.#entries.delete(url);
      });
    }
    return (await entry).fetch;
  }

  async #create(url: string): Promise<ProxyEntry> {
    let undici: UndiciModule;
    let dispatcher: ProxyDispatcher;
    try {
      undici = await this.load();
      dispatcher = new undici.ProxyAgent(url);
    } catch (cause) {
      throw new ProviderProxyError({ cause });
    }
    const fetch: ProviderFetch = async (input, init) => {
      try {
        return await undici.fetch(input, { ...(init as Record<string, unknown> | undefined), dispatcher });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw new ProviderProxyError({ cause: error });
      }
    };
    return { dispatcher, fetch };
  }

  async dispose(): Promise<void> {
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    const results = await Promise.allSettled(entries.map(async (pending) => {
      const entry = await pending.catch(() => undefined);
      await entry?.dispatcher.close();
    }));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed !== undefined) throw failed.reason;
  }
}

export function normalizeProviderProxyUrl(rawUrl: string): string {
  let parsed: URL;
  try { parsed = new URL(rawUrl.trim()); } catch { throw new ProviderProxyError(); }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || !parsed.hostname) throw new ProviderProxyError();
  parsed.username = ""; parsed.password = ""; parsed.search = ""; parsed.hash = ""; parsed.pathname = "/";
  return parsed.toString();
}

// A literal specifier, so a copied plugin's build and the artifact import check can see it.
async function loadUndici(): Promise<UndiciModule> {
  return import("undici") as Promise<UndiciModule>;
}
