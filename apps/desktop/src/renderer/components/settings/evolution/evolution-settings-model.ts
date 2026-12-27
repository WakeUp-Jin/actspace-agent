import type {
  EvaluationCloudProvider,
  EvaluationEnvironmentStatus,
  EvaluationHarborStatus,
  EvaluationPlace,
  EvaluationProviderConnectInput,
  EvolutionDatasetSource,
} from "@actspace/shared";

/** 设置 › 自进化 里「评估环境」的纯逻辑：每家的固定信息、每行右边显示什么、点一行做什么、连接表单变成入参。不碰 React。 */

export type EvaluationFieldId = "tokenId" | "tokenSecret" | "apiKey" | "apiUrl";

export type EvaluationField = {
  readonly id: EvaluationFieldId;
  readonly label: string;
  readonly placeholder: string;
  readonly secret: boolean;
};

export type EvaluationProviderCopy = {
  readonly name: string;
  /** 「获取 Token」「获取 API Key」里的名字，也是「正在验证 …」里的名字。 */
  readonly secretName: string;
  readonly getUrl: string;
  readonly fields: readonly EvaluationField[];
  readonly advanced: readonly EvaluationField[];
};

export const EVALUATION_PROVIDER_COPY: Readonly<Record<EvaluationCloudProvider, EvaluationProviderCopy>> = {
  modal: {
    name: "Modal",
    secretName: "Token",
    getUrl: "https://modal.com/settings/tokens",
    fields: [
      { id: "tokenId", label: "Token ID", placeholder: "ak-…", secret: false },
      { id: "tokenSecret", label: "Token Secret", placeholder: "as-…", secret: true },
    ],
    advanced: [],
  },
  daytona: {
    name: "Daytona",
    secretName: "API Key",
    getUrl: "https://app.daytona.io/dashboard/keys",
    fields: [{ id: "apiKey", label: "API Key", placeholder: "dtn_…", secret: true }],
    advanced: [{ id: "apiUrl", label: "API 地址", placeholder: "https://app.daytona.io/api", secret: false }],
  },
};

export const ENVIRONMENT_NAME: Readonly<Record<EvaluationPlace, string>> = {
  local: "本机 Docker",
  modal: EVALUATION_PROVIDER_COPY.modal.name,
  daytona: EVALUATION_PROVIDER_COPY.daytona.name,
};

export const ENVIRONMENT_ORDER: readonly EvaluationPlace[] = ["local", "modal", "daytona"];

/** 一行的右边：一段文字（可带红色）加可选的一个按钮。 */
export type EnvironmentFoot =
  | { readonly kind: "text"; readonly text: string; readonly tone: "muted" | "danger"; readonly mono?: boolean; readonly action?: "recheck" | "manage" }
  | { readonly kind: "connect"; readonly disabled: boolean };

export function environmentFoot(place: EvaluationPlace, status: EvaluationEnvironmentStatus | null): EnvironmentFoot {
  if (place === "local") {
    if (!status) return { kind: "text", text: "正在检查…", tone: "muted" };
    if (status.local.ok) return { kind: "text", text: "已就绪", tone: "muted" };
    return { kind: "text", text: status.local.detail ?? "Docker 没有运行", tone: "danger", action: "recheck" };
  }
  const provider = status?.[place];
  if (!provider?.connected) return { kind: "connect", disabled: status?.harbor.state !== "installed" };
  return { kind: "text", text: provider.label ?? "", tone: "muted", mono: true, action: "manage" };
}

/** 点一行：本机、已连接的云端直接选中；没连接的云端 Harbor 装好了才打开连接弹窗，否则不响应。 */
export function environmentAction(place: EvaluationPlace, status: EvaluationEnvironmentStatus | null): "select" | "open-dialog" | "none" {
  if (place === "local") return "select";
  if (status?.[place].connected) return "select";
  return status?.harbor.state === "installed" ? "open-dialog" : "none";
}

/** Harbor 行右边显示什么：一段文字、一个按钮，或转圈；失败原因放在行下面。 */
export type HarborRow = {
  readonly text?: string;
  readonly tone?: "muted" | "faint";
  readonly action?: "install" | "update" | "reinstall";
  readonly busy: boolean;
  readonly error?: string;
};

export function harborRow(harbor: EvaluationHarborStatus | undefined): HarborRow {
  if (!harbor) return { text: "正在检查…", tone: "muted", busy: false };
  switch (harbor.state) {
    case "installed": return { text: harbor.version ? `已安装 ${harbor.version}` : "已安装", tone: "muted", busy: false };
    case "installing": return { busy: true };
    case "missing": return { action: "install", busy: false };
    case "outdated": return { action: "update", busy: false };
    case "failed": return { action: "reinstall", busy: false, ...(harbor.error ? { error: harbor.error } : {}) };
    case "unavailable": return { text: "不可用", tone: "faint", busy: false };
  }
}

/** 代理地址写了就要以 http:// 或 https:// 开头；没有问题（或留空）返回 undefined。 */
export function proxyProblem(text: string): string | undefined {
  const value = text.trim();
  return value !== "" && !/^https?:\/\//i.test(value) ? "代理地址要以 http:// 或 https:// 开头。" : undefined;
}

export type ConnectForm = Readonly<Partial<Record<EvaluationFieldId, string>>>;

/**
 * 表单变成入参。留空的字段不带（沿用已保存的）；Daytona 的地址没改过不带，清空了传 `""`（恢复默认）。
 * `savedApiUrl` 是已保存的地址，表单里的地址和它一样就算没改。
 */
export function connectInput(provider: EvaluationCloudProvider, form: ConnectForm, savedApiUrl?: string): EvaluationProviderConnectInput {
  const value = (id: EvaluationFieldId) => (form[id] ?? "").trim();
  if (provider === "modal") {
    return { provider, ...(value("tokenId") ? { tokenId: value("tokenId") } : {}), ...(value("tokenSecret") ? { tokenSecret: value("tokenSecret") } : {}) };
  }
  const url = value("apiUrl");
  const changed = form.apiUrl !== undefined && url !== (savedApiUrl ?? "");
  return { provider, ...(value("apiKey") ? { apiKey: value("apiKey") } : {}), ...(changed ? { apiUrl: url } : {}) };
}

/** 提交前在界面上就能判断的问题；没有问题返回 undefined。 */
export function connectProblem(input: EvaluationProviderConnectInput): string | undefined {
  if (input.provider !== "daytona") return undefined;
  const url = typeof input.apiUrl === "string" ? input.apiUrl.trim() : "";
  return url !== "" && !/^https?:\/\//i.test(url) ? "API 地址要以 http:// 或 https:// 开头。" : undefined;
}

/** 弹窗里的提交按钮能不能点：没连过时每个必填字段都要有；已连过时只要有一处改动。 */
export function connectReady(provider: EvaluationCloudProvider, form: ConnectForm, connected: boolean, savedApiUrl?: string): boolean {
  const input = connectInput(provider, form, savedApiUrl);
  if (provider === "modal") {
    const modal = input as { tokenId?: string; tokenSecret?: string };
    return Boolean(modal.tokenId && modal.tokenSecret);
  }
  const daytona = input as { apiKey?: string; apiUrl?: string };
  return connected ? Boolean(daytona.apiKey) || daytona.apiUrl !== undefined : Boolean(daytona.apiKey);
}

export function datasetLabel(source: EvolutionDatasetSource): string {
  return source.kind === "registry" ? source.name : source.path;
}

/** 写成路径的当本机目录，其余当登记表里的名字。 */
export function parseDataset(text: string): EvolutionDatasetSource {
  const value = text.trim();
  return /^([/~]|[A-Za-z]:[\\/])/.test(value) ? { kind: "directory", path: value } : { kind: "registry", name: value };
}
