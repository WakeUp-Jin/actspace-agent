import { constants } from "node:fs";
import { open, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { legacyModelIdFromKey, normalizeModelKey, type SearchUsageResult } from "@actspace/shared";
import { HostRequestError, isRecord, stringParam, type HostMethod, type HostResult, type ServiceAppSettings } from "@actspace/shared/host-protocol";
import { isServiceUpdate, validateEndpoint, type ServiceSettings } from "@actspace/settings";
import type { HostMethodRegistry } from "./rpc.js";
import { trustedDesktop, type HostRequestContext } from "./server.js";

type Params = Readonly<Record<string, unknown>>;
const revision = (p: Params) => stringParam(p, "expectedRevision", 256);
function invalid(): never { throw new HostRequestError("Invalid settings change"); }
function strings(value: unknown) { return Array.isArray(value) && value.every(v => typeof v === "string") ? value : invalid(); }
function provider(id: unknown) {
  switch (id) {
    case "deepseek": case "openrouter": case "kimi": return "connection:" + id;
    case "speech-minimax": return "speech:minimax";
    case "image-generation": return "image:generation";
    case "zhipu": case "tavily": case "tinyfish": case "exa": return "search:" + id;
    default: return invalid();
  }
}
function view(store: ServiceSettings): ServiceAppSettings {
  const { models, general, tools, skills, media } = store.current;
  const has = (id: string) => ({ hasApiKey: !!store.read("connection", id) });
  const search = (id: string) => ({ hasApiKey: !!store.read("search", id) });
  return {
    version: 2, defaultModelId: models.taskBindings.defaultChat ? legacyModelIdFromKey(models.taskBindings.defaultChat) ?? null : null,
    providers: { deepseek: has("deepseek"), kimi: has("kimi"), openrouter: has("openrouter") },
    searchProviders: { deepseek: has("deepseek"), zhipu: search("zhipu"), tavily: search("tavily"), exa: search("exa"), tinyfish: search("tinyfish") },
    agent: { systemPromptPath: join(store.root, "AGENTS.md"), temperature: general.taskDefaults.temperature,
      maxTokens: general.taskDefaults.maxOutputTokens, disabledTools: tools.disabledTools, bashAlwaysAsk: tools.bash.alwaysAsk },
    skills, installedModels: models.installed, customModels: models.definitions,
    imageGeneration: { ...media.imageGeneration, hasApiKey: !!store.read("image", "generation") },
  };
}
export function registerSettings(registry: HostMethodRegistry, store: ServiceSettings) {
  function add<M extends HostMethod>(method: M, run: (p: Params, context: HostRequestContext) => Promise<HostResult<M>>) { registry.add(method, 1, run); }
  add("settings.get", async () => view(store));
  add("settings.update", async p => {
    if (Object.keys(p).some(k => !["agent", "skills", "defaultModelId", "expectedRevision"].includes(k))) invalid();
    await store.commit(revision(p), ["models", "general", "tools", "skills"], ({ settings }) => {
      if (p.defaultModelId !== undefined) settings.models.taskBindings.defaultChat = p.defaultModelId === null ? null : normalizeModelKey(p.defaultModelId) ?? invalid();
      if (p.skills !== undefined) {
        if (!isRecord(p.skills)) invalid();
        if (p.skills.disabled !== undefined) settings.skills.disabled = strings(p.skills.disabled);
      }
      const a = p.agent;
      if (a === undefined) return;
      if (!isRecord(a)) invalid();
      const defaults = settings.general.taskDefaults;
      if (a.temperature !== undefined) defaults.temperature = a.temperature === null ||
        (typeof a.temperature === "number" && a.temperature >= 0 && a.temperature <= 2) ? a.temperature : invalid();
      if (a.maxTokens !== undefined) defaults.maxOutputTokens = a.maxTokens === null ||
        (typeof a.maxTokens === "number" && Number.isSafeInteger(a.maxTokens) && a.maxTokens > 0) ? a.maxTokens : invalid();
      if (a.systemPromptPath !== undefined && a.systemPromptPath !== join(store.root, "AGENTS.md")) invalid();
      if (a.disabledTools !== undefined) settings.tools.disabledTools = strings(a.disabledTools);
      if (a.bashAlwaysAsk !== undefined) settings.tools.bash.alwaysAsk = typeof a.bashAlwaysAsk === "boolean" ? a.bashAlwaysAsk : invalid();
    });
    return view(store);
  });
  add("settings.getV4", async () => store.snapshot());
  add("settings.updateV4", async (p, context) => {
    if (!isServiceUpdate(p)) return invalid();
    // Paired clients may round-trip an unchanged tools snapshot, but cannot hide local feedback.
    if (p.namespace === "tools" && "computerUseVisualCursor" in p.patch
      && p.patch.computerUseVisualCursor !== (store.current.tools.computerUseVisualCursor ?? true)
      && !trustedDesktop(context)) return invalid();
    return store.update(p);
  });
  add("settings.getSearchUsage", () => getSearchUsage(store));
  add("providers.setKey", async p => {
    const id = provider(p.provider);
    await store.commit(revision(p), [id.startsWith("connection:") ? "models" : id.startsWith("search:") ? "tools" : "media"], () => {},
      { [id]: stringParam(p, "apiKey", 16384) });
    return { ok: true };
  });
  add("providers.clearKey", async p => {
    const id = provider(p.provider);
    await store.commit(revision(p), [id.startsWith("connection:") ? "models" : id.startsWith("search:") ? "tools" : "media"], () => {}, { [id]: null });
    return { ok: true };
  });
  add("settings.updateImageGeneration", async p => {
    const baseUrl = stringParam(p, "baseUrl", 2048), model = stringParam(p, "model", 512);
    validateEndpoint(baseUrl);
    await store.commit(revision(p), ["media"], ({ settings }) => { settings.media.imageGeneration = { baseUrl, model }; },
      p.apiKey === undefined ? {} : { "image:generation": stringParam(p, "apiKey", 16384) });
    return { ok: true, settings: view(store).imageGeneration };
  });
  const path = join(store.root, "AGENTS.md");
  add("settings.readSystemPrompt", () => store.readPrompt(async () => {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
    if (!file) return { path, content: "" };
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) invalid();
      return { path, content: await file.readFile("utf8") };
    } finally { await file.close(); }
  }));
  add("settings.writeSystemPrompt", async p => {
    const content = p.content;
    if (typeof content !== "string" || Buffer.byteLength(content) > 1024 * 1024) invalid();
    const tmp = path + "." + randomUUID();
    try {
      await writeFile(tmp, content, { flag: "wx", mode: 0o600, flush: true });
      await store.commitPrompt(revision(p), tmp);
      return { path, content };
    } finally { await unlink(tmp).catch(() => {}); }
  });
}

async function getSearchUsage(store: ServiceSettings): Promise<SearchUsageResult> {
  const key = store.read("search", "tavily");
  if (!key) return { ok: false, error: "未配置 Tavily API Key。" };
  try {
    const response = await fetch("https://api.tavily.com/usage", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { ok: false, error: `Tavily 用量查询失败（HTTP ${response.status}）。` };
    const data = (await response.json()) as { account?: { plan_usage?: number; plan_limit?: number | null } };
    return {
      ok: true,
      tavily: {
        planUsage: data.account?.plan_usage ?? 0,
        planLimit: data.account?.plan_limit ?? null,
      },
    };
  } catch {
    return { ok: false, error: "Tavily 用量查询失败（网络错误或超时）。" };
  }
}
