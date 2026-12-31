import type { AgentCreateInput, AgentModelRef, AgentRecord } from "./agent";
import type { BoardChange } from "./board";
import type { SpaceDeliverReceipt, SpaceDeliverRequest, SpaceMessageIndexEntry, SpaceMessagePage, SpaceMessagePageQuery } from "./message";
import type { SpaceRole, Unsubscribe } from "./common";
import type { SpaceStatsMessages } from "./stats";
import type { SubscriptionChange } from "./subscription";
import type { PermissionMode } from "../runtime-v2/permission";

/** Space（V1-03）：一个协调 Agent 带几个 Worker Agent 一起解决一件事。每个 Agent 在里面有一条连续的工作记录（一条带 `space` 文件头字段的会话）。 */

export type SpaceStatus = "active" | "archived";

/** 成员在哪跑：`local` 本机，`server` 服务器。 */
export type SpaceMemberLocation = "local" | "server";

export type SpaceMemberAddedBy = "user" | "coordinator";
export type SpaceSendMemberReceipt = { readonly callId: string };
export type SpaceStopMemberReceipt = { readonly callIds: readonly string[] };
/** The same public projection for local and remote members, including pre-session edits. */
export type SpaceMemberPermissionReceipt = Readonly<Pick<import("../host-protocol/calls").PermissionReceipt,
  "permissionMode" | "version" | "stale">>;

/** `space.json` 里的成员（Worker Agent）。协调 Agent 不在这个列表里，见 `SpaceCoordinator`。 */
export type SpaceMember = {
  readonly binding?: import("../host-protocol/calls").MemberBinding;
  readonly address?: import("../host-protocol/calls").InstanceAddress;
  readonly permissionVersion?: number;
  readonly permissionMode?: PermissionMode;
  readonly agentId: string;
  /** 它在这个 Space 里的那条工作记录。 */
  readonly sessionId: string;
  readonly addedBy: SpaceMemberAddedBy;
  readonly location: SpaceMemberLocation;
  /** 只有 `location: "server"` 有。 */
  readonly serverMode?: "agent" | "hand";
  /**
   * 服务器成员的显示名快照：加入时写入，名册里服务器 Agent 改名时跟着改。只有 `location: "server"` 有。
   * 服务器移除后名册记录被删，重启后只剩这里的名字；名册里还查得到时以名册为准。旧记录没有这个字段。
   */
  readonly displayName?: string;
  readonly joinedAt: string;
  /** Set when this Worker's session works in its own git worktree (the second and later Workers of a git-repo Space). */
  readonly worktree?: SpaceMemberWorktree;
};

/**
 * 已移出的成员留下的名字和头像快照。名册里删掉局部 Agent 后就查不到它了，
 * 但统计的「按 Agent」、库的交付者、看板的完成数都要继续写它的名字。移出时写入，之后不改。
 */
export type SpaceRemovedMember = {
  readonly binding?: import("../host-protocol/calls").MemberBinding;
  readonly address?: import("../host-protocol/calls").InstanceAddress;
  readonly agentId: string;
  /** 它在这个 Space 里的那条工作记录；统计和库靠它找回它的数。 */
  readonly sessionId: string;
  readonly name: string;
  readonly avatar: number;
  readonly removedAt: string;
};

export type SpaceMemberWorktree = { readonly path: string; readonly branch: string; readonly baseBranch: string };

/** No local session. Only address.sessionId names the eventual execution session. */
export type RemoteSpaceMember = SpaceMember & {
  readonly location: "server";
  readonly sessionId: "";
  readonly address: import("../host-protocol/calls").InstanceAddress;
  readonly binding: import("../host-protocol/calls").MemberBinding;
  readonly permissionMode: PermissionMode;
  readonly permissionVersion: number;
  readonly serverMode: "agent" | "hand";
};

export type SpaceCoordinator = {
  /** 协调 Agent 的工作记录（会话 id）。 */
  readonly sessionId: string;
  /** 协调 Agent 用的模型；null：用会话默认。 */
  readonly model: AgentModelRef | null;
};

/** `space.json` 的内容；`instructions` 的正文存在同目录的 `AGENTS.md` 里。 */
export type SpaceRecord = {
  readonly schemaVersion: 1;
  /** `spc_` 开头的随机 id。 */
  readonly id: string;
  readonly name: string;
  readonly avatar: number;
  /**
   * Space 指令（Markdown）：所有成员都要遵守的目标和规矩。正文就是 `<Space 目录>/AGENTS.md`，这里是服务读到的那份。
   * 文件可以被协调 Agent 或用户直接改，服务在每轮开始前重读；最多用 64 KB。
   */
  readonly instructions: string;
  /** 文件超过 64 KB：`instructions` 只有开头能放下的整行。不写进 `space.json`，每次读文件时重新判断。 */
  readonly instructionsOversize?: true;
  /** 工作目录；不填用默认工作区。第一版只有一个。 */
  readonly workDir?: string;
  readonly coordinator: SpaceCoordinator;
  readonly members: readonly SpaceMember[];
  /** 移出过的成员，按移出先后；旧 Space 没有这个字段（它们移出的成员查不到名字）。 */
  readonly removedMembers?: readonly SpaceRemovedMember[];
  readonly state: SpaceStatus;
  readonly createdAt: string;
  readonly archivedAt?: string;
  /**
   * 成员权限：协调 Agent 和所有成员会话共用的权限模式。建会话后套用，改它时所有会话一起切换。
   * 缺字段表示这个 Space 还没升级过（Host 启动恢复或取消归档时升级一次），见设计规范 3.4。界面显示时按「替我审批」处理。
   */
  readonly memberPermission?: PermissionMode;
  /** 协调 Agent 提议留下、用户还没处理的局部 Agent id（界面的「留下」卡片）。留下（promote）、不用（`dismissKeep`）、移出 Space 后清掉。 */
  readonly keepSuggested?: readonly string[];
  /** 用户点过「不用」的局部 Agent id，只用来保证不再提议；界面不用读。 */
  readonly keepDismissed?: readonly string[];
};

/**
 * 成员状态，由后端算好再推给界面（接口与界面清单第 4 节）。
 * awaiting-decision 等你决定（有待处理的审批）；error 出错（上一轮失败）；working 运行中；has-result 有结果（做完了，用户还没看）；
 * idle 空闲；stopped 已停下（用户按过停止，信箱里可能有没处理的来信）；halted 停住（所在的 Space 已归档）。
 */
export type MemberStatus = "awaiting-decision" | "error" | "working" | "has-result" | "idle" | "stopped" | "halted";
export const MEMBER_STATUSES: readonly MemberStatus[] = Object.freeze(["awaiting-decision", "error", "working", "has-result", "idle", "stopped", "halted"]);

export type SpaceMemberState = {
  readonly remote?: import("../host-protocol/calls").MemberStatusSnapshot;
  readonly status: MemberStatus;
  /** `stopped` 时带上没处理的来信数量。 */
  readonly pendingInbox?: number;
};

/** 成员面板里的一项：记录加名字、状态。 */
export type SpaceMemberView = SpaceMember &
  SpaceMemberState & {
    /** 由执行端提供，仅显示。 */
    readonly workDir?: string;
    readonly name: string;
    readonly description: string;
    readonly avatar: number;
    /** 局部的（只属于这个 Space）：头部一直有「留下」。 */
    readonly local: boolean;
  };

export type SpaceCoordinatorView = SpaceCoordinator & SpaceMemberState;

export type SpaceDetail = {
  readonly space: SpaceRecord;
  readonly coordinator: SpaceCoordinatorView;
  readonly members: readonly SpaceMemberView[];
};

/** Space 列表里的一项：名字、头像、等你决定的数量。含已归档的。 */
export type SpaceSummary = {
  readonly id: string;
  readonly name: string;
  readonly avatar: number;
  readonly state: SpaceStatus;
  readonly memberCount: number;
  /**
   * 等你决定的数量（左栏 Space 后面的数字）= 协调 Agent 和成员会话里没处理的审批数 + 没处理的「留下」提议数 + 没处理的订阅提议数。
   * 已归档的 Space 是 0。变化时经 `observeAll` 推出来。
   */
  readonly awaitingDecision: number;
  /** 这个 Space 实际使用的工作目录（左栏悬停提示用）：设置过就是它，没设置就是 Host 的默认工作区；Host 拿不到默认路径时缺省。 */
  readonly workDir?: string;
  readonly createdAt: string;
  readonly archivedAt?: string;
};

/** Space 列表的变化（左栏分区用）：新增、更新（改名、指令、归档、取回、等你决定数变化等）、删除。先用 `list()` 取现状，再收变化。 */
export type SpaceListChange =
  | { readonly type: "added"; readonly summary: SpaceSummary }
  | { readonly type: "updated"; readonly summary: SpaceSummary }
  | { readonly type: "removed"; readonly id: string };

export type SpaceCreateInput = {
  readonly name: string;
  readonly instructions?: string;
  readonly workDir?: string;
  readonly avatar?: number;
  /** 从名册拉进来的全局 Worker Agent。 */
  readonly memberAgentIds?: readonly string[];
  readonly coordinatorModel?: AgentModelRef | null;
};

export type SpacePatch = {
  readonly name?: string;
  readonly instructions?: string;
  /** null：清掉，回到默认工作区。 */
  readonly workDir?: string | null;
  readonly avatar?: number;
  readonly coordinatorModel?: AgentModelRef | null;
  /** 改了以后，协调 Agent 和所有成员会话一起切到这个模式（包括单独改过的）。 */
  readonly memberPermission?: PermissionMode;
};

/** 协调 Agent 新建局部 Worker Agent 时给的东西；工作指引写进它的 `context/system.md`。 */
export type NewLocalAgentInput = Pick<AgentCreateInput, "name" | "description" | "avatar"> & {
  readonly guidance: string;
  /** 不给就和协调 Agent 用同一个。 */
  readonly model?: AgentModelRef | string | null;
  readonly reasoningEffort?: string;
  readonly workDir?: string;
};

export type UpdateMemberInput = Partial<Pick<NewLocalAgentInput, "name" | "description" | "guidance" | "reasoningEffort" | "workDir">> & {
  readonly model?: string;
};

export type AddMemberInput =
  | { readonly addedBy: SpaceMemberAddedBy; readonly agentId: string }
  | { readonly addedBy: "coordinator"; readonly create: NewLocalAgentInput };

export type AddMemberResult = { readonly member: SpaceMember; readonly agent: AgentRecord; readonly created: boolean };

/** 归档前提示有几个 Agent 正在跑。 */
export type SpaceArchivePreview = { readonly runningMembers: number };
/** 删除前列出会一起消失的局部 Worker Agent。交付的文件在工作目录里，删 Space 不会删它们，所以不列。 */
export type SpaceDeletePreview = {
  readonly runningMembers: number;
  readonly localAgents: readonly { readonly id: string; readonly name: string }[];
};

/**
 * 库里的一项：Space 里某个文件最近一次被交付（`present`）的记录。
 * 同一个绝对路径只出一项，交付者和时间取最近那次；`SpaceService.library` 按 `deliveredAt` 从新到旧给。
 */
export type SpaceLibraryEntry = {
  readonly from?: { readonly hostId: string };
  /** 文件的绝对路径。 */
  readonly path: string;
  /** 文件名（路径最后一段）。 */
  readonly name: string;
  /** 最近一次交付的时间。 */
  readonly deliveredAt: string;
  /** 最近一次是谁交的；已移出的成员照样有名字。 */
  readonly deliveredBy: {
    readonly role: "coordinator" | "member";
    /** 成员才有。 */
    readonly agentId?: string;
    readonly name: string;
    readonly removed: boolean;
  };
  /** 交付时的会话。 */
  readonly sessionId: string;
  /** 文件现在还在不在；被删或挪走了界面把这行划线。 */
  readonly exists: boolean;
};

/** 一个 Space 被观察时推给界面的事件（接口与界面清单第 3 节）。先给完整现状（`get`），之后只推变化。 */
export type SpaceChange =
  | { readonly type: "space-changed"; readonly space: SpaceRecord }
  | { readonly type: "members-changed"; readonly members: readonly SpaceMemberView[] }
  | { readonly type: "member-status"; readonly sessionId: string; readonly agentId?: string; readonly role: SpaceRole; readonly state: SpaceMemberState }
  | { readonly type: "board-changed"; readonly change: BoardChange }
  /** 新写入的交付改变了库清单。事件不带文件，打开的库面板收到后重读 spaces.library。 */
  | { readonly type: "library-changed" }
  | { readonly type: "message"; readonly entry: SpaceMessageIndexEntry }
  | { readonly type: "subscription"; readonly change: SubscriptionChange }
  /** 协调 Agent 提议留下某个局部 Worker Agent。 */
  | { readonly type: "keep-suggested"; readonly agentId: string };

/** 一条会话（Worker 或协调 Agent）每次请求前能看到的 Space 信息（V1-03 第 4 节）。`version` 在名字、指令、成员名单变化时加一，没变就不重复放进输入。 */
export type SpaceSessionContext = {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly instructions: string;
  /** Space 指令文件在本机的绝对路径。只有本机会话有；发给服务器成员的那份不带。 */
  readonly instructionsPath?: string;
  readonly role: SpaceRole;
  readonly archived: boolean;
  /** 这条会话自己；协调 Agent 没有 agentId。 */
  readonly self: { readonly agentId?: string; readonly name: string };
  readonly members: readonly { readonly agentId: string; readonly name: string; readonly description: string; readonly local: boolean; readonly model?: AgentModelRef | null }[];
  /** The Worker's own git worktree, when it has one; tool-space tells the model about it. */
  readonly worktree?: SpaceMemberWorktree;
  readonly version: number;
};

/**
 * Space 服务（全局，`space.service`，实现在 `@actspace/space`）。
 * 看板另有 `SpaceBoardService`，订阅另有 `SubscriptionService`；界面的 `spaces.board` 读看板服务，这里不重复。
 */
export interface SpaceService {
  sendMember(spaceId: string, agentId: string, input: string, requestId: string): Promise<SpaceSendMemberReceipt>;
  stopMember(spaceId: string, agentId: string, callId?: string): Promise<SpaceStopMemberReceipt>;
  setMemberPermission(spaceId: string, agentId: string, permissionMode: PermissionMode, version: number): Promise<SpaceMemberPermissionReceipt>;
  setServerMode(spaceId: string, agentId: string, mode: "agent" | "hand"): Promise<void>;
  list(): Promise<readonly SpaceSummary[]>;
  get(spaceId: string): Promise<SpaceDetail | null>;
  create(input: SpaceCreateInput): Promise<SpaceDetail>;
  update(spaceId: string, patch: SpacePatch): Promise<SpaceRecord>;
  updateMember(spaceId: string, agentId: string, patch: UpdateMemberInput): Promise<{ agent: AgentRecord; workDir: string }>;
  addMember(spaceId: string, input: AddMemberInput): Promise<AddMemberResult>;
  removeMember(spaceId: string, agentId: string): Promise<void>;
  previewArchive(spaceId: string): Promise<SpaceArchivePreview>;
  archive(spaceId: string): Promise<SpaceRecord>;
  restore(spaceId: string): Promise<SpaceRecord>;
  previewDelete(spaceId: string): Promise<SpaceDeletePreview>;
  delete(spaceId: string): Promise<void>;
  /** 消息流水，分页，最新的在前翻。 */
  messages(spaceId: string, query?: SpaceMessagePageQuery): Promise<SpaceMessagePage>;
  library(spaceId: string): Promise<readonly SpaceLibraryEntry[]>;
  /** 消息记录按方向的条数（统计标签用）。 */
  messageStats(spaceId: string): Promise<SpaceStatsMessages>;
  /** 投递：Agent 之间的消息、结果通知、外部事件、回复流水。订阅模块只经它投递外部事件。 */
  deliver(request: SpaceDeliverRequest): Promise<SpaceDeliverReceipt>;
  /** 向用户提议留下某个局部 Worker Agent。同一个 Agent 只问一次，由系统保证；已经问过（含用户点过「不用」）返回 false。 */
  suggestKeep(spaceId: string, agentId: string): Promise<boolean>;
  /** 用户对「留下」卡片点「不用」：从 `keepSuggested` 去掉，以后不再提议这个 Agent。已经处理过的不报错。 */
  dismissKeep(spaceId: string, agentId: string): Promise<void>;
  /** 远程成员按本次加入的 binding.memberId，本机成员和协调者按本机会话号。 */
  markViewed(spaceId: string, viewId: string): void;
  /** 一条会话每次请求前要看的 Space 信息。只读内存，不读文件；不在任何 Space 里返回 undefined。 */
  sessionContext(sessionId: string): SpaceSessionContext | undefined;
  /**
   * 重读这个 Space 的指令文件（最多 64 KB），和内存里的不一样就换掉并通知界面。
   * 每轮开始前调一次：协调 Agent 或用户直接改了文件，下一轮所有成员就用新的。Space 不存在时什么都不做。
   */
  syncInstructions(spaceId: string): Promise<void>;
  /** 开始接收一个 Space 的实时事件（界面的 `spaces.observe`）；返回取消函数（`spaces.unobserve`）。 */
  observe(spaceId: string, listener: (change: SpaceChange) => void): Unsubscribe;
  /** 接收所有 Space 的列表变化（界面的左栏分区）；返回取消函数。 */
  observeAll(listener: (change: SpaceListChange) => void): Unsubscribe;
}

/** 订阅模块只需要 Space 服务的一个方法：只经它投递外部事件。订阅模块的测试用假实现。 */
export type SpaceDeliverPort = Pick<SpaceService, "deliver">;
