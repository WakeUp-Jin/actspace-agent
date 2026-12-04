import type { SourceAccount, SourceDefinition, SourceField, SourceTestInput, SpaceJsonValue, SubscriptionInput, SubscriptionPatch, SubscriptionProposal, SubscriptionView } from "@actspace/shared";
import { fieldInitialValue, fieldSubmitValue } from "../../settings/source-accounts/SourceFieldInput";
import { nextRun, type ScheduleDraft } from "./schedule-next";

/** 订阅表单的纯逻辑：初始值、哪些字段现在要显示、校验、拼成提交的内容、「检查连接」的前置检查。 */

export type FormState = {
  readonly name: string;
  readonly account: string;
  readonly replyAllowed: boolean;
  /** 过滤条件字段的当前值（表单里的样子：文字或开关；密钥字段不在里面）。 */
  readonly values: Readonly<Record<string, SpaceJsonValue>>;
  /** 订阅自己的密钥字段（不自动生成的那种）里填的内容。 */
  readonly secret: string;
  /** 已有的 webhook 点了「重新生成」：保存时给空串。 */
  readonly regenerate: boolean;
};

export const secretFieldOf = (source: SourceDefinition): SourceField | undefined => source.configSchema.filter.find((field) => field.type === "secret");
export const needsAccount = (source: SourceDefinition): boolean => source.configSchema.account.length > 0;

export function initialFormState(source: SourceDefinition, from?: { readonly record?: SubscriptionView; readonly proposal?: SubscriptionProposal }): FormState {
  const stored = from?.record?.filter ?? from?.proposal?.filter ?? {};
  const values: Record<string, SpaceJsonValue> = {};
  for (const field of source.configSchema.filter) {
    if (field.type === "secret") continue;
    values[field.key] = fieldInitialValue(field, stored[field.key]);
  }
  // 定时来源的「方式」是分段选择，不能一个都不选：没有默认值就选第一个。
  if (isScheduleSource(source) && values.mode === "") {
    const first = source.configSchema.filter.find((field) => field.key === "mode")?.options?.[0];
    if (first) values.mode = first.value;
  }
  return {
    name: from?.record?.name ?? from?.proposal?.name ?? "",
    account: from?.record?.account ?? "",
    replyAllowed: from?.record?.replyAllowed ?? from?.proposal?.replyAllowed ?? false,
    values,
    secret: "",
    regenerate: false,
  };
}

// ---------- 定时来源：按「方式」决定显示哪些字段 ----------

const SCHEDULE_KEYS_BY_MODE: Readonly<Record<string, readonly string[]>> = {
  interval: ["minutes"],
  daily: ["time"],
  weekly: ["weekday", "time"],
  cron: ["cron"],
};
const SCHEDULE_MODE_DEPENDENT = new Set(["minutes", "time", "weekday", "cron"]);

export const isScheduleSource = (source: SourceDefinition): boolean => source.kind === "schedule" && source.configSchema.filter.some((field) => field.key === "mode");

/** 现在要显示（和提交）的过滤字段，不含密钥。定时来源按「方式」隐藏不相干的输入。 */
export function visibleFilterFields(source: SourceDefinition, values: FormState["values"]): SourceField[] {
  const fields = source.configSchema.filter.filter((field) => field.type !== "secret");
  if (!isScheduleSource(source)) return fields;
  const mode = typeof values.mode === "string" ? values.mode : "";
  const shown = SCHEDULE_KEYS_BY_MODE[mode];
  return fields.filter((field) => !SCHEDULE_MODE_DEPENDENT.has(field.key) || (shown?.includes(field.key) ?? false));
}

const text = (value: SpaceJsonValue | undefined): string => (typeof value === "string" ? value : "");

/** 定时来源的「下一次」：字段表撑得起来（当前方式要的输入都有）才算，否则不显示也不校验。 */
export function scheduleNext(source: SourceDefinition, values: FormState["values"], now?: number) {
  if (!isScheduleSource(source)) return null;
  const keys = new Set(source.configSchema.filter.map((field) => field.key));
  const mode = text(values.mode);
  const needed = SCHEDULE_KEYS_BY_MODE[mode];
  if (!needed || !needed.every((key) => keys.has(key))) return null;
  const draft: ScheduleDraft = {
    mode,
    minutes: text(values.minutes),
    time: text(values.time),
    weekday: text(values.weekday),
    cron: text(values.cron),
    timezone: keys.has("timezone") ? text(values.timezone) : Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  return nextRun(draft, now);
}

// ---------- 校验 ----------

const WHITELIST_KEYS = new Set(["senders", "whitelist"]);
const REPO_KEYS = new Set(["repositories", "repo"]);

const isEmpty = (field: SourceField, value: SpaceJsonValue | undefined): boolean => {
  if (field.type === "boolean") return false;
  const submit = fieldSubmitValue(field, value);
  return submit === undefined || (Array.isArray(submit) && submit.length === 0);
};

const REQUIRED_TEXT: Readonly<Record<string, string>> = { text: "填触发时发的那段话" };

function requiredMessage(field: SourceField): string {
  if (WHITELIST_KEYS.has(field.key)) return "发信人白名单不能空，至少填一个";
  if (REPO_KEYS.has(field.key)) return "填一个仓库，例如 shop/payments";
  return REQUIRED_TEXT[field.key] ?? `先填「${field.label}」`;
}

/** 第一条红字校验；没有错误返回 null。 */
export function validateForm(source: SourceDefinition, state: FormState, options: { readonly record?: SubscriptionView; readonly now?: number } = {}): string | null {
  if (!state.name.trim()) return "先给这条订阅起个名字";
  if (needsAccount(source) && !state.account) return "先选一个来源账号";
  for (const field of visibleFilterFields(source, state.values)) {
    const value = state.values[field.key];
    if (field.required && isEmpty(field, value)) return requiredMessage(field);
    if (field.type === "number" && text(value).trim() !== "" && fieldSubmitValue(field, value) === undefined) return `「${field.label}」要填数字`;
  }
  const secret = secretFieldOf(source);
  if (secret?.required && !secret.generate && !options.record?.hasSecret && !state.secret.trim()) return `先填「${secret.label}」`;
  const next = scheduleNext(source, state.values, options.now);
  if (next && !next.ok) return "时间格式不对";
  return null;
}

// ---------- 提交 ----------

function buildFilter(source: SourceDefinition, state: FormState): Record<string, SpaceJsonValue> {
  const filter: Record<string, SpaceJsonValue> = {};
  for (const field of visibleFilterFields(source, state.values)) {
    const value = fieldSubmitValue(field, state.values[field.key]);
    if (value !== undefined) filter[field.key] = value;
  }
  return filter;
}

/** 订阅自己的密钥：自动生成的字段新建时不给（由系统生成）；编辑时点了「重新生成」给空串；其余照填的给。 */
function secretFor(source: SourceDefinition, state: FormState, editing: boolean): { readonly secret?: string } {
  const field = secretFieldOf(source);
  if (!field) return {};
  if (field.generate) return editing && state.regenerate ? { secret: "" } : {};
  return state.secret !== "" ? { secret: state.secret } : {};
}

export function buildCreateInput(source: SourceDefinition, state: FormState, createdBy: "user" | "proposal"): SubscriptionInput {
  return {
    name: state.name.trim(),
    source: source.kind,
    ...(needsAccount(source) && state.account ? { account: state.account } : {}),
    filter: buildFilter(source, state),
    replyAllowed: source.supportsReply && state.replyAllowed,
    enabled: true,
    ...secretFor(source, state, false),
    createdBy,
  };
}

export function buildUpdatePatch(source: SourceDefinition, state: FormState): SubscriptionPatch {
  return {
    name: state.name.trim(),
    ...(needsAccount(source) && state.account ? { account: state.account } : {}),
    filter: buildFilter(source, state),
    replyAllowed: source.supportsReply && state.replyAllowed,
    ...secretFor(source, state, true),
  };
}

// ---------- 检查连接 ----------

/** 不用请求就知道的问题（红字）；没有返回 null。 */
export function testPrecheck(source: SourceDefinition, state: FormState): string | null {
  if (needsAccount(source) && !state.account) return "还没选来源账号";
  for (const field of visibleFilterFields(source, state.values)) {
    if (REPO_KEYS.has(field.key) && field.required && isEmpty(field, state.values[field.key])) return "没填仓库，没法检查";
    if (WHITELIST_KEYS.has(field.key) && field.required && isEmpty(field, state.values[field.key])) return "白名单是空的，收不到任何人的信";
  }
  return null;
}

export function buildTestInput(source: SourceDefinition, state: FormState, accounts: readonly SourceAccount[]): SourceTestInput {
  const account = accounts.find((item) => item.id === state.account);
  return {
    ...(account ? { account: { id: account.id, name: account.name, config: account.config } } : {}),
    filter: buildFilter(source, state),
    ...(state.secret !== "" ? { secret: state.secret } : {}),
  };
}

/** 检查通过时的绿字：后端有话说就用后端的，没有按来源给默认。 */
export function testOkText(source: SourceDefinition, message?: string): string {
  if (message?.trim()) return message;
  if (source.kind === "webhook") return "本机地址能收到请求";
  if (source.kind === "schedule") return "时间表可以用";
  return "连接正常，收得到消息";
}

export const testFailText = (message?: string): string => `连不上：${message?.trim() || "没有说明原因"}`;
