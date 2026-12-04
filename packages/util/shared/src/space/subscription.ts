import type { SpaceJsonValue, Unsubscribe } from "./common";

/** 订阅（V1-06）：外面的事件变成给协调 Agent 的一条消息；订阅模块只认来源接口，不认识任何具体来源。 */

// ---------- 来源的描述 ----------

export type SourceFieldType = "text" | "multiline" | "secret" | "number" | "boolean" | "select" | "list";

/** 来源要填的一个字段。界面按它生成表单，加新来源不用改界面代码。`secret` 类型的字段只进不出。 */
export type SourceField = {
  readonly key: string;
  readonly label: string;
  readonly type: SourceFieldType;
  readonly required?: boolean;
  readonly description?: string;
  readonly placeholder?: string;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly default?: SpaceJsonValue;
  /** 只用于 `secret` 字段：空着保存时由订阅模块生成随机密钥（32 字节十六进制），界面可以「重新生成」（保存时给空串）。生成的明文只在那次保存的返回里带一次（`generatedSecret`）。来源不自己生成、不反写。 */
  readonly generate?: boolean;
};

/** 账号和过滤条件各有哪些字段，用来校验和生成表单。没有账号的来源（定时、webhook）`account` 是空的。 */
export type SourceConfigSchema = { readonly account: readonly SourceField[]; readonly filter: readonly SourceField[] };

export type SourceDefinition = {
  /** 稳定的名字，例如 "feishu"。 */
  readonly kind: string;
  readonly displayName: string;
  readonly configSchema: SourceConfigSchema;
  /** 有没有回复能力（实现了 `SourcePlugin.send`）。 */
  readonly supportsReply: boolean;
};

// ---------- 事件 ----------

/** 来源整理成统一样子的一个事件。同一个事件无论从哪条路进来，`id` 都相同。 */
export type ExternalEvent = {
  readonly id: string;
  /**
   * 这个事件落在哪几条订阅上（来源自己按每条订阅的过滤条件判断过）。同一个账号可以被几个 Space 的订阅共用，
   * 订阅模块按这里逐条投递，不再自己猜。空数组等于被过滤。
   */
  readonly subscriptionIds: readonly string[];
  readonly account?: string;
  /** 同一段对话的标识：一个群、一个 PR、一封邮件的往来。 */
  readonly conversation: string;
  readonly sender: { readonly id: string; readonly name?: string; readonly human: boolean };
  /** 是不是直接对机器人说的：私聊，或者 @ 了它。 */
  readonly addressed: boolean;
  readonly at: string;
  readonly text: string;
  /** 回信地址，只有这个来源自己看得懂。 */
  readonly replyAddress?: SpaceJsonValue;
  readonly url?: string;
};

export type SourceReceiveResult = "stored" | "duplicate" | "filtered";

/** 事件处理到哪一步（`events.jsonl` 的一行记录）。 */
export type ExternalEventStage = "stored" | "delivered" | "reply-pending" | "replied" | "reply-failed";

export type ExternalEventRecord = {
  readonly eventId: string;
  readonly subscriptionId: string;
  readonly at: string;
  readonly sender: ExternalEvent["sender"];
  readonly conversation: string;
  readonly replyAddress?: SpaceJsonValue;
  readonly stage: ExternalEventStage;
  readonly error?: string;
};

// ---------- 账号和订阅 ----------

/** 来源账号，全局的，不属于某个 Space：一份凭据，可以被几条订阅共用。密钥只进不出：读回来只有 `hasSecret`。 */
export type SourceAccount = {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  /** 非密钥的字段（服务器地址、App ID 之类）。 */
  readonly config: Readonly<Record<string, SpaceJsonValue>>;
  readonly hasSecret: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type SourceAccountInput = {
  /** 改已有账号时给；不给就新建。 */
  readonly id?: string;
  readonly kind: string;
  readonly name: string;
  readonly config: Readonly<Record<string, SpaceJsonValue>>;
  /** 密钥：不给 = 保持原样；给空串 = 清除。密钥经 Host 端口存进 `secrets.json`，不进这条记录。 */
  readonly secret?: string;
};

/**
 * 系统生成的密钥（`SourceField.generate`）只在生成它的那次返回里带一次明文，让界面给用户看一次、带复制；
 * 之后读回（`list`、`listAccounts`）只有 `hasSecret`。明文不进日志、事件和任何落盘记录。
 */
export type GeneratedSecretOnce = { readonly generatedSecret?: string };
/** `saveAccount` 的返回：账号加这次生成的密钥（如果这次生成了）。 */
export type SourceAccountSaved = SourceAccount & GeneratedSecretOnce;

export type SubscriptionCreatedBy = "user" | "proposal";

/** 订阅，挂在 Space 上（`spaces/<id>/subscriptions.json`）。 */
export type SubscriptionRecord = {
  readonly id: string;
  readonly spaceId: string;
  readonly name: string;
  readonly source: string;
  /** 用哪个来源账号（定时和 webhook 没有）。 */
  readonly account?: string;
  /** 过滤条件，各来源不同（定时的触发时间和话、webhook 的模板、GitHub 的仓库……）。 */
  readonly filter: Readonly<Record<string, SpaceJsonValue>>;
  /** 允不允许协调 Agent 回复这条订阅来的事件（Q8：这个开关就是同意）。 */
  readonly replyAllowed: boolean;
  readonly enabled: boolean;
  /** 订阅自己有密钥（webhook 的签名密钥）时为真；密钥本身不出现。 */
  readonly hasSecret: boolean;
  readonly createdAt: string;
  readonly createdBy: SubscriptionCreatedBy;
};

export type SubscriptionInput = {
  readonly name: string;
  readonly source: string;
  readonly account?: string;
  readonly filter?: Readonly<Record<string, SpaceJsonValue>>;
  readonly replyAllowed?: boolean;
  readonly enabled?: boolean;
  /** 订阅自己的密钥（webhook）；规则同 `SourceAccountInput.secret`。 */
  readonly secret?: string;
  readonly createdBy?: SubscriptionCreatedBy;
};
export type SubscriptionPatch = Partial<Omit<SubscriptionInput, "source" | "createdBy">>;

/** `create`、`update`、同意提议时的返回：订阅视图加这次生成的密钥（如果这次生成了）。 */
export type SubscriptionSaved = SubscriptionView & GeneratedSecretOnce;

export type SubscriptionHealthState = "connecting" | "connected" | "error" | "disabled" | "stopped";

export type SubscriptionStatus = {
  readonly state: SubscriptionHealthState;
  /** 出错时的原因。 */
  readonly reason?: string;
  readonly lastEventAt?: string;
};

/**
 * 订阅列表里的一条：记录加状态（已连接、出错和原因、上次收到事件的时间）。
 * `endpoint`：这条订阅现在能被外面调用的本机地址（只有 webhook 这类自己监听的来源有；还没分配端口时没有）。
 * 它不含签名密钥，密钥只在生成那一次出现。
 */
export type SubscriptionView = SubscriptionRecord & { readonly status: SubscriptionStatus; readonly endpoint?: string };

/** 协调 Agent 提议加一条订阅；界面出一张卡片，用户同意后打开填好一半的表单，补上凭据再保存。 */
export type SubscriptionProposalInput = {
  readonly source: string;
  readonly name?: string;
  readonly filter?: Readonly<Record<string, SpaceJsonValue>>;
  readonly replyAllowed?: boolean;
  readonly reason: string;
};
export type SubscriptionProposalStatus = "pending" | "approved" | "rejected";
export type SubscriptionProposal = SubscriptionProposalInput & {
  readonly id: string;
  readonly spaceId: string;
  readonly proposedAt: string;
  readonly status: SubscriptionProposalStatus;
};

/** 订阅相关的变化（界面的 `subscription-status`、`subscription-proposed`）。 */
export type SubscriptionChange =
  | { readonly type: "status"; readonly subscriptionId: string; readonly status: SubscriptionStatus }
  | { readonly type: "proposed"; readonly proposal: SubscriptionProposal }
  /** 回复外部的状态变了（发送中 → 已发 / 失败），界面上那条回复据此更新。 */
  | { readonly type: "reply"; readonly subscriptionId: string; readonly eventId: string; readonly stage: Extract<ExternalEventStage, "reply-pending" | "replied" | "reply-failed">; readonly error?: string };

// ---------- 来源接口 ----------

export type SourceHealth = {
  readonly state: "connecting" | "connected" | "error" | "stopped";
  readonly reason?: string;
  /** 只说明某个账号或某条订阅的状态时给；不给就是这个来源整体。 */
  readonly accountId?: string;
  readonly subscriptionId?: string;
};

/** 给来源存读到的位置、已见过的 id。订阅模块按来源 kind 隔离，来源之间互不影响。 */
export interface SourceStateStore {
  get(key: string): Promise<SpaceJsonValue | undefined>;
  set(key: string, value: SpaceJsonValue): Promise<void>;
  delete(key: string): Promise<void>;
}

/** 来源运行时看到的账号：带密钥。只在订阅模块和来源插件之间传，不进界面和日志。 */
export type SourceRuntimeAccount = {
  readonly id: string;
  readonly name: string;
  readonly config: Readonly<Record<string, SpaceJsonValue>>;
  readonly secret?: string;
};

export type SourceRuntimeSubscription = {
  readonly id: string;
  readonly spaceId: string;
  readonly name: string;
  readonly account?: string;
  readonly filter: Readonly<Record<string, SpaceJsonValue>>;
  readonly secret?: string;
  readonly replyAllowed: boolean;
};

/** 这个来源现在该为哪些账号、哪些启用的订阅工作。 */
export type SourceConfiguration = {
  readonly accounts: readonly SourceRuntimeAccount[];
  readonly subscriptions: readonly SourceRuntimeSubscription[];
};

/** 订阅模块交给来源的唯一入口。来源必须等 `receive` 返回，再向平台确认收到（先存后确认）。 */
export interface SourceHost {
  receive(event: ExternalEvent): Promise<SourceReceiveResult>;
  readonly state: SourceStateStore;
  /** 上报状态：已连接、出错和原因。 */
  report(health: SourceHealth): void;
  /** 现在的账号和启用的订阅；有订阅增删、启停、改过滤时 `onConfigurationChange` 回调。 */
  configuration(): SourceConfiguration;
  onConfigurationChange(listener: () => void): Unsubscribe;
}

export type OutboundReply = {
  /** 同一条回复带同一个编号，来源用平台的去重能力保证只发出一条。 */
  readonly replyId: string;
  readonly eventId: string;
  readonly subscriptionId: string;
  readonly conversation: string;
  readonly replyAddress?: SpaceJsonValue;
  readonly text: string;
  readonly account?: SourceRuntimeAccount;
};

export type SourceTestInput = {
  readonly account?: SourceRuntimeAccount;
  readonly filter: Readonly<Record<string, SpaceJsonValue>>;
  readonly secret?: string;
};
export type SourceTestResult = { readonly ok: boolean; readonly message?: string };

/** `AbortSignal` 的结构类型：shared 不带 DOM 和 Node 的类型库，Node 的 `AbortSignal` 满足它。 */
export interface SourceAbortSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** 一种来源（飞书、定时、GitHub、邮件、webhook 各一个插件）。来源不发自己的东西：机器人自己发的消息直接略过。 */
export interface SourcePlugin {
  readonly kind: string;
  readonly configSchema: SourceConfigSchema;
  /** 开始工作，`signal` 取消时结束。 */
  start(host: SourceHost, signal: SourceAbortSignal): Promise<void>;
  /** 回复。没有回复能力的来源不实现。要能重复调用。 */
  send?(reply: OutboundReply): Promise<"sent" | "gone">;
  /** 保存前检查凭据和连通性。 */
  test?(input: SourceTestInput): Promise<SourceTestResult>;
  /** 自己监听端口的来源（webhook）给出某条订阅现在的本机地址；还没分配就返回 `undefined`。地址里不能带密钥。 */
  endpoint?(subscriptionId: string): string | undefined;
}

export type SourceRegistration = { readonly definition: SourceDefinition; readonly plugin: SourcePlugin };

// ---------- 服务 ----------

export type ReplyExternalRequest = { readonly spaceId: string; readonly eventId: string; readonly text: string };
export type ReplyRetryRequest = { readonly spaceId: string; readonly eventId: string };
export type ReplyExternalResult = {
  readonly replyId: string;
  /** `pending`：已记待发，正在重试（5 秒、5 分钟各一次）；失败会通知协调 Agent。 */
  readonly state: "sent" | "pending" | "failed";
  readonly error?: string;
};

/**
 * 订阅服务（全局，`im.subscription`，实现在 `@actspace/subscription`）。
 * 来源插件靠 `registerSource` 登记自己，装上就有，卸掉就停；订阅模块不依赖任何来源的实现包。
 */
export interface SubscriptionService {
  // 订阅
  list(spaceId: string): Promise<readonly SubscriptionView[]>;
  create(spaceId: string, input: SubscriptionInput): Promise<SubscriptionSaved>;
  update(spaceId: string, subscriptionId: string, patch: SubscriptionPatch): Promise<SubscriptionSaved>;
  delete(spaceId: string, subscriptionId: string): Promise<void>;
  /** 保存前检查凭据和连通性。 */
  test(source: string, input: SourceTestInput): Promise<SourceTestResult>;
  // 来源
  sources(): readonly SourceDefinition[];
  registerSource(registration: SourceRegistration): Unsubscribe;
  // 来源账号
  listAccounts(): Promise<readonly SourceAccount[]>;
  saveAccount(input: SourceAccountInput): Promise<SourceAccountSaved>;
  deleteAccount(accountId: string): Promise<void>;
  // 提议
  listProposals(spaceId: string): Promise<readonly SubscriptionProposal[]>;
  propose(spaceId: string, input: SubscriptionProposalInput): Promise<SubscriptionProposal>;
  /** 同意或拒绝提议。同意时带上用户补全后的订阅内容。 */
  decideProposal(spaceId: string, proposalId: string, decision: { readonly decision: "reject" } | { readonly decision: "approve"; readonly subscription: SubscriptionInput }): Promise<SubscriptionSaved | null>;
  // 回复
  replyExternal(request: ReplyExternalRequest): Promise<ReplyExternalResult>;
  /**
   * 重发失败的回复（界面的「重试」）：只有最后一条回复是失败状态才重发，沿用原来的回复编号，来源按编号去重。
   * 已经发出或正在发送的拒绝并写明原因（`CONFLICT`）。
   */
  retryReply(request: ReplyRetryRequest): Promise<ReplyExternalResult>;
  // Space 生命周期
  /** Space 归档：这个 Space 的订阅全部停下，不收事件；取回时再启动。 */
  setSpaceArchived(spaceId: string, archived: boolean): Promise<void>;
  /** Space 删除：订阅、事件记录全部清掉。 */
  forgetSpace(spaceId: string): Promise<void>;
  observe(spaceId: string, listener: (change: SubscriptionChange) => void): Unsubscribe;
}
