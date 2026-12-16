import type {
  ChannelInput, ChannelView, RouteTarget, RouteTargetsInput, SourceAccountPreset, SourceDefinition, SourceField, SourceTestInput, SpaceJsonValue,
} from "@actspace/shared";
import { fieldInitialValue, fieldSubmitValue, parseListText } from "./SourceFieldInput";

/**
 * 渠道接入页的纯逻辑（V1-07 第 7.2 节）：哪些字段画在外面、哪些收进高级设置，初始值，邮箱后缀预填，
 * 校验，拼成提交的内容，「检查连接」和「按群指定」要的凭据。表单组件只负责画。
 */

export type ChannelFormState = {
  readonly name: string;
  /** 默认 Space；一个 Space 都没有时是空串。 */
  readonly spaceId: string;
  /** 账号的非密钥字段（表单里的样子：文字或开关）。 */
  readonly config: Readonly<Record<string, SpaceJsonValue>>;
  /** 渠道自己的过滤条件字段。 */
  readonly filter: Readonly<Record<string, SpaceJsonValue>>;
  readonly secret: string;
  /** 按群、按仓库指定：`{ 群 ID 或 owner/repo: spaceId }`，不含「跟默认走」的。 */
  readonly routes: Readonly<Record<string, string>>;
  readonly replyAllowed: boolean;
  /** 用户手动改过的账号字段：邮箱后缀预填时不覆盖。 */
  readonly touched: readonly string[];
};

export type ChannelField = { readonly scope: "account" | "filter"; readonly field: SourceField };

const fieldsOf = (source: SourceDefinition, advanced: boolean): ChannelField[] => [
  ...source.configSchema.account.filter((field) => (field.advanced ?? false) === advanced).map((field): ChannelField => ({ scope: "account", field })),
  ...source.configSchema.filter.filter((field) => (field.advanced ?? false) === advanced).map((field): ChannelField => ({ scope: "filter", field })),
];

/** 画在外面的字段：账号字段（含密钥）在前，过滤字段在后，都是 `advanced` 不为真的。 */
export const outsideFields = (source: SourceDefinition): ChannelField[] => fieldsOf(source, false);
/** 收进「高级设置」的字段。 */
export const advancedFields = (source: SourceDefinition): ChannelField[] => fieldsOf(source, true);
export const secretFieldOf = (source: SourceDefinition): SourceField | undefined => source.configSchema.account.find((field) => field.type === "secret");

// ---------- 自动名字（C6） ----------

/** 「{来源名} · {标识}」。`nameFrom` 字段名以 id 结尾的（飞书的 appId）标识取前 8 位，其余取全值；标识还没填时只有来源名。和后端的规则一致。 */
export function autoChannelName(source: SourceDefinition, config: FormValues): string {
  const nameFrom = source.channel?.nameFrom;
  const raw = nameFrom ? config[nameFrom] : undefined;
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return source.displayName;
  return `${source.displayName} · ${nameFrom && /id$/i.test(nameFrom) ? value.slice(0, 8) : value}`;
}

type FormValues = Readonly<Record<string, SpaceJsonValue>>;

// ---------- 邮箱后缀预填（C9） ----------

const domainOf = (value: SpaceJsonValue | undefined): string => {
  const text = typeof value === "string" ? value : "";
  const at = text.lastIndexOf("@");
  return at < 0 ? "" : text.slice(at + 1).trim().toLowerCase();
};

/** 邮箱地址的后缀对上了哪一条预填；没有预填表或没对上返回 null。 */
export function presetFor(source: SourceDefinition, config: FormValues): SourceAccountPreset | null {
  const domain = (preset: SourceAccountPreset) => domainOf(config[preset.field]);
  return source.accountPresets?.find((preset) => preset.suffixes.includes(domain(preset))) ?? null;
}

export type PresetMatch = { readonly kind: "known"; readonly suffix: string } | { readonly kind: "unknown" };

/** 服务器字段上方那句话要说什么：填的地址有后缀才算；对上了是「known」，没对上是「unknown」。没有预填表返回 null。 */
export function presetMatch(source: SourceDefinition, config: FormValues): PresetMatch | null {
  const first = source.accountPresets?.[0];
  if (!first) return null;
  const suffix = domainOf(config[first.field]);
  if (!suffix) return null;
  return presetFor(source, config) ? { kind: "known", suffix } : { kind: "unknown" };
}

/** 预填：对上了就把这条预填的字段填进来，用户手动改过的字段（`touched`）不覆盖。 */
export function applyPreset(source: SourceDefinition, state: ChannelFormState): ChannelFormState {
  const preset = presetFor(source, state.config);
  if (!preset) return state;
  const config: Record<string, SpaceJsonValue> = { ...state.config };
  for (const [key, value] of Object.entries(preset.values)) {
    const field = source.configSchema.account.find((item) => item.key === key);
    if (!field || state.touched.includes(key)) continue;
    config[key] = fieldInitialValue(field, value);
  }
  return { ...state, config };
}

/** 编辑已有渠道时哪些字段算「手动改过」：和它的预填不一样的；没有对上预填的，预填会动到的字段全算手动改过。 */
function initialTouched(source: SourceDefinition, config: FormValues): readonly string[] {
  const presets = source.accountPresets ?? [];
  if (presets.length === 0) return [];
  const preset = presetFor(source, config);
  if (!preset) return [...new Set(presets.flatMap((item) => Object.keys(item.values)))];
  return Object.entries(preset.values)
    .filter(([key, value]) => {
      const field = source.configSchema.account.find((item) => item.key === key);
      return field ? config[key] !== fieldInitialValue(field, value) : false;
    })
    .map(([key]) => key);
}

// ---------- 初始值和改字段 ----------

export function initialChannelState(source: SourceDefinition, channel: ChannelView | undefined, defaultSpaceId: string): ChannelFormState {
  const config: Record<string, SpaceJsonValue> = {};
  for (const field of source.configSchema.account) {
    if (field.type !== "secret") config[field.key] = fieldInitialValue(field, channel?.config[field.key]);
  }
  const filter: Record<string, SpaceJsonValue> = {};
  for (const field of source.configSchema.filter) filter[field.key] = fieldInitialValue(field, channel?.filter[field.key]);
  return {
    name: channel?.name ?? "",
    spaceId: channel?.spaceId ?? defaultSpaceId,
    config,
    filter,
    secret: "",
    routes: channel?.routes ?? {},
    replyAllowed: channel?.replyAllowed ?? true,
    touched: channel ? initialTouched(source, config) : [],
  };
}

/** 改一个账号字段：记下手动改过，改的是邮箱地址时按后缀重新预填。 */
export function setConfigValue(source: SourceDefinition, state: ChannelFormState, key: string, value: SpaceJsonValue): ChannelFormState {
  const isPresetSource = source.accountPresets?.some((preset) => preset.field === key) ?? false;
  const next: ChannelFormState = {
    ...state,
    config: { ...state.config, [key]: value },
    touched: isPresetSource || state.touched.includes(key) ? state.touched : [...state.touched, key],
  };
  return isPresetSource ? applyPreset(source, next) : next;
}

export const setFilterValue = (state: ChannelFormState, key: string, value: SpaceJsonValue): ChannelFormState => ({ ...state, filter: { ...state.filter, [key]: value } });

/** 指定一个群 / 仓库送到哪个 Space；空串是「跟默认走」，直接去掉这一项。 */
export function setRoute(state: ChannelFormState, key: string, spaceId: string): ChannelFormState {
  const { [key]: _removed, ...rest } = state.routes;
  return { ...state, routes: spaceId === "" ? rest : { ...rest, [key]: spaceId } };
}

// ---------- 分流的可选项 ----------

/** GitHub 这类 `targets: "field"` 的来源：可选项取表单里那个列表字段现在填的值。 */
export function fieldRouteTargets(source: SourceDefinition, state: ChannelFormState): string[] {
  const route = source.channel?.route;
  if (!route || route.targets !== "field") return [];
  const value = state.filter[route.field];
  return parseListText(typeof value === "string" ? value : "");
}

/** 按群指定列表里的一行。`gone`：已经指定、但来源那边现在没有这一项了（机器人退群）。 */
export type RouteItem = { readonly key: string; readonly label: string; readonly gone: boolean };

/**
 * 分流列表要画哪些行。`source`：来源给的可选项（`fetched`），拿到之前只列已经指定的；已经指定但不在可选项里的照样列出，名字用 ID，
 * 标记 `gone`。`field`：表单里那个列表字段填的值。
 */
export function routeItems(source: SourceDefinition, state: ChannelFormState, fetched: readonly RouteTarget[] | null): RouteItem[] {
  const route = source.channel?.route;
  if (!route) return [];
  if (route.targets === "field") return fieldRouteTargets(source, state).map((key) => ({ key, label: key, gone: false }));
  if (!fetched) return Object.keys(state.routes).map((key) => ({ key, label: key, gone: false }));
  const known = new Set(fetched.map((target) => target.key));
  return [
    ...fetched.map((target) => ({ key: target.key, label: target.label, gone: false })),
    ...Object.keys(state.routes).filter((key) => !known.has(key)).map((key) => ({ key, label: key, gone: true })),
  ];
}

// ---------- 校验 ----------

const WHITELIST_KEYS = new Set(["senders", "whitelist"]);
const REPO_KEYS = new Set(["repositories", "repo"]);

const itemValue = (state: ChannelFormState, item: ChannelField): SpaceJsonValue | undefined => (item.scope === "account" ? state.config[item.field.key] : state.filter[item.field.key]);

const isEmptyValue = (field: SourceField, value: SpaceJsonValue | undefined): boolean => {
  if (field.type === "boolean") return false;
  const submit = fieldSubmitValue(field, value);
  return submit === undefined || (Array.isArray(submit) && submit.length === 0);
};

/** 对没有预设的地址，只在服务器字段还没填全时提示并展开。 */
export function needsServerSettings(source: SourceDefinition, state: ChannelFormState): boolean {
  return presetMatch(source, state.config)?.kind === "unknown" && source.configSchema.account.some(field =>
    field.advanced && field.required && isEmptyValue(field, state.config[field.key]));
}

function requiredMessage(field: SourceField): string {
  if (WHITELIST_KEYS.has(field.key)) return "发信人白名单不能空，至少填一个";
  if (REPO_KEYS.has(field.key)) return "填一个仓库，例如 shop/payments";
  return `先填 ${field.label}`;
}

/** 这个字段现在算不算「没填」。密钥已经设过的不用再填。 */
function missing(item: ChannelField, state: ChannelFormState, channel: ChannelView | undefined): boolean {
  if (!item.field.required) return false;
  if (item.field.type === "secret") return !(channel?.hasSecret ?? false) && state.secret.trim() === "";
  return isEmptyValue(item.field, itemValue(state, item));
}

function fieldProblem(items: readonly ChannelField[], state: ChannelFormState, channel: ChannelView | undefined): string | null {
  for (const item of items) {
    if (missing(item, state, channel)) return requiredMessage(item.field);
    const value = itemValue(state, item);
    if (item.field.type === "number" && typeof value === "string" && value.trim() !== "" && fieldSubmitValue(item.field, value) === undefined) return `「${item.field.label}」要填数字`;
  }
  return null;
}

/** 第一条红字校验：外面的必填字段，再是 Space，再是高级设置里的必填字段；没有错误返回 null。 */
export function validateChannel(source: SourceDefinition, state: ChannelFormState, channel?: ChannelView): string | null {
  return fieldProblem(outsideFields(source), state, channel)
    ?? (state.spaceId === "" ? "先选消息送到哪个 Space" : null)
    ?? fieldProblem(advancedFields(source), state, channel);
}

/** 没有请求就知道没法检查的：还没填的账号必填字段（含密钥）。写成「还没填 A 和 B，没法检查」。 */
export function testPrecheck(source: SourceDefinition, state: ChannelFormState, channel?: ChannelView): string | null {
  const labels = source.configSchema.account
    .filter((field) => missing({ scope: "account", field }, state, channel))
    .map((field) => field.label);
  return labels.length > 0 ? `还没填 ${labels.join(" 和 ")}，没法检查` : null;
}

// ---------- 提交 ----------

function accountConfig(source: SourceDefinition, state: ChannelFormState): Record<string, SpaceJsonValue> {
  const config: Record<string, SpaceJsonValue> = {};
  for (const field of source.configSchema.account) {
    if (field.type === "secret") continue;
    const value = fieldSubmitValue(field, state.config[field.key]);
    if (value !== undefined) config[field.key] = value;
  }
  return config;
}

function channelFilter(source: SourceDefinition, state: ChannelFormState): Record<string, SpaceJsonValue> {
  const filter: Record<string, SpaceJsonValue> = {};
  for (const field of source.configSchema.filter) {
    const value = fieldSubmitValue(field, state.filter[field.key]);
    if (value !== undefined) filter[field.key] = value;
  }
  return filter;
}

/** 提交的 routes：去掉「跟默认走」的和指定给默认 Space 的（等于没指定）；GitHub 再去掉已经不在仓库列表里的。 */
function submitRoutes(source: SourceDefinition, state: ChannelFormState): Record<string, string> {
  const allowed = source.channel?.route?.targets === "field" ? new Set(fieldRouteTargets(source, state)) : null;
  return Object.fromEntries(Object.entries(state.routes).filter(([key, target]) => target !== "" && target !== state.spaceId && (!allowed || allowed.has(key))));
}

export function buildChannelInput(source: SourceDefinition, state: ChannelFormState, channel?: ChannelView): ChannelInput {
  const name = state.name.trim();
  return {
    ...(channel ? { id: channel.id } : {}),
    kind: source.kind,
    ...(name ? { name } : {}),
    config: accountConfig(source, state),
    // 不填 = 不改；新建没有密钥字段也不给。
    ...(secretFieldOf(source) && state.secret !== "" ? { secret: state.secret } : {}),
    spaceId: state.spaceId,
    routes: submitRoutes(source, state),
    filter: channelFilter(source, state),
    ...(source.supportsReply ? { replyAllowed: state.replyAllowed } : {}),
  };
}

function runtimeAccount(source: SourceDefinition, state: ChannelFormState, channel: ChannelView | undefined) {
  return {
    // 没保存过的渠道 id 是空串；已保存的密钥留空时由后端用存着的密钥。
    id: channel?.id ?? "",
    name: state.name.trim() || autoChannelName(source, state.config),
    config: accountConfig(source, state),
    ...(state.secret !== "" ? { secret: state.secret } : {}),
  };
}

export const buildTestInput = (source: SourceDefinition, state: ChannelFormState, channel?: ChannelView): SourceTestInput => ({
  account: runtimeAccount(source, state, channel),
  filter: channelFilter(source, state),
});

export const buildRouteTargetsInput = (source: SourceDefinition, state: ChannelFormState, channel?: ChannelView): RouteTargetsInput => ({
  kind: source.kind,
  account: runtimeAccount(source, state, channel),
});

// ---------- 检查连接的文字 ----------

/** 检查通过的绿字：后端有话说就用后端的，没有给默认。 */
export const testOkText = (message?: string): string => (message?.trim() ? message : "连接正常，收得到消息");
export const testFailText = (message?: string): string => `连不上：${message?.trim() || "没有说明原因"}`;
