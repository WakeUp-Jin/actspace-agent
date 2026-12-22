import type { HOST_METHOD_REGISTRY } from "@actspace/agent-host/plugin";
import type { LLM_METHODS_VIEW } from "@actspace/llm-service";
import type { SETTINGS_HOST } from "@actspace/settings";
import type { STATS_HOST_VIEW, STATS_METHODS_VIEW, STATS_READ_MODEL_SERVICE, STATS_SESSIONS_VIEW } from "@actspace/stats-read-model";
import type { ServiceOf } from "@actspace/cordis-adapter";
import type { LOOP_CHECKPOINT_VIEW } from "@actspace/agent-loop";
import type { AGENT_SESSION_ADMISSION_VIEW, APPLICATION_AGENT_RUNTIME_VIEW, APPLICATION_BROWSER_TOOLS_VIEW, APPLICATION_CONTEXT_ENGINE_VIEW, APPLICATION_SESSIONS_VIEW } from "@actspace/agent-service";
import type { DISCLOSURE_HOST_VIEW } from "@actspace/context-disclosure";
import type { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import type { ENGLISH_LEARNING_SESSIONS_VIEW } from "@actspace/english-learning";
import type { HAND_SESSIONS_VIEW } from "@actspace/hand-service";
import type { EVALUATION_EVOLUTION_VIEW, EVALUATION_HOST_VIEW, EVALUATION_ROSTER_VIEW, EVALUATION_STORAGE_VIEW } from "@actspace/harness-evaluation";
import type { HEADLESS_AGENT_RUNTIME_VIEW, HEADLESS_SESSIONS_VIEW } from "@actspace/headless";
import type { HARNESS_EVOLUTION_SERVICE, HARNESS_ENGINEER_AGENT_RUNTIME_VIEW, HARNESS_ENGINEER_DIAGNOSTIC_VIEW, HARNESS_ENGINEER_HOST_VIEW } from "@actspace/harness-engineer";
import type { HARNESS_ENGINEER_SESSIONS_VIEW } from "@actspace/harness-engineer/prompt-plugin";
import type { PLUGIN_EDITS_HOST_VIEW } from "@actspace/plugin-manager";
import type { CHECKPOINT_SESSIONS_VIEW, SESSION_CHECKPOINT_SERVICE } from "@actspace/session-checkpoint-policy";
import type { JSONL_STORAGE_HOST_VIEW } from "@actspace/session-persistence-jsonl";
import type { ROSTER_AGENT_RUNTIME_VIEW, ROSTER_HOST_VIEW, ROSTER_METHODS, ROSTER_MODELS_VIEW, ROSTER_SETTINGS_VIEW, ROSTER_SERVICE, ROSTER_SESSIONS_VIEW, ROSTER_SPACES_VIEW } from "@actspace/roster";
import type { LOCAL_ENTRANCE_HOST_VIEW } from "@actspace/local-entrance";
import type { SESSION_STORAGE_SERVICE } from "@actspace/session-storage";
import type { SPACE_HOST_VIEW, SPACE_METHODS_VIEW, SPACE_USAGE_VIEW, SPACE_SERVICE, SPACE_SUBSCRIPTION_VIEW, SPACE_TEXTS_RUNTIME_VIEW } from "@actspace/space";
import type { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import type { SPACE_BOARD_HOST_VIEW, SPACE_BOARD_SERVICE } from "@actspace/space-board";
import type { TOOL_SPACE_BOARD_VIEW, TOOL_SPACE_DELIVERY_VIEW, TOOL_SPACE_ROSTER_VIEW, TOOL_SPACE_SESSIONS_VIEW, TOOL_SPACE_SPACE_VIEW, TOOL_SPACE_SUBSCRIPTION_VIEW, TOOL_SPACE_TRANSCRIPT_VIEW } from "@actspace/tool-space";
import type { SPACE_REMOTE_SESSIONS_VIEW } from "@actspace/tool-space-remote";
import type { SESSION_TRANSCRIPT_SERVICE, TRANSCRIPT_HOST_VIEW, TRANSCRIPT_ROSTER_VIEW, TRANSCRIPT_SESSIONS_VIEW, TRANSCRIPT_STORAGE_VIEW } from "@actspace/session-transcript";
import type { SIDE_CHAT_SESSIONS_VIEW } from "@actspace/side-chat";
import type { BROWSER_TOOLS_SERVICE } from "@actspace/tool-browser";
import type { PWSH_SESSION_HOST_VIEW } from "@actspace/tool-pwsh";
import type { SHELL_SESSION_HOST_VIEW } from "@actspace/tool-shell";
import type { COMPUTER_USE_SESSIONS_VIEW } from "@actspace/tool-computer-use/plugin";
import type { TODO_SESSIONS_VIEW } from "@actspace/tool-todo";
import type { AGENT_MODEL_SETTINGS_VIEW, AGENT_RUNTIME_HOST_PORT, AGENT_RUNTIME_SERVICE, MODELS_HOST_PORT, SESSION_RUNTIME_HOST_PORT, SESSION_RUNTIME_SERVICE } from "../service-keys.js";

/**
 * 视图和真实服务的对照表，只做类型检查，运行时没有内容。
 *
 * 视图（`serviceView`）是取用方对别的包的服务写的局部声明，取用方那边看不到真实类型。Runtime 依赖两边，
 * 所以在这里逐个核对：真实服务必须满足视图要的成员。服务改了签名而视图没跟上，下面对应那一行编译不过。
 *
 * 新增一个视图时在这里补一行，写成 `Covers<真实服务, ServiceOf<typeof 视图>>`。`pnpm check:service-access` 按这个写法读每一行：
 * 仓库里的视图在这里没有对照行，或者一行里两边不是同一个 id，检查都会失败。
 */
type Covers<Provider extends View, View> = Provider;

type Sessions = ServiceOf<typeof SESSION_RUNTIME_SERVICE>;
type AgentRuntime = ServiceOf<typeof AGENT_RUNTIME_SERVICE>;
type SessionHost = ServiceOf<typeof SESSION_RUNTIME_HOST_PORT>;
type AgentHost = ServiceOf<typeof AGENT_RUNTIME_HOST_PORT>;

type Methods = ServiceOf<typeof HOST_METHOD_REGISTRY>;

export type ServiceViewConformance = {
  readonly rosterMethods: Covers<Methods, ServiceOf<typeof ROSTER_METHODS>>;
  readonly llmMethods: Covers<Methods, ServiceOf<typeof LLM_METHODS_VIEW>>;
  readonly spaceMethods: Covers<Methods, ServiceOf<typeof SPACE_METHODS_VIEW>>;
  readonly statsMethods: Covers<Methods, ServiceOf<typeof STATS_METHODS_VIEW>>;
  readonly rosterSettings: Covers<ServiceOf<typeof SETTINGS_HOST>, ServiceOf<typeof ROSTER_SETTINGS_VIEW>>;
  readonly agentModelSettings: Covers<ServiceOf<typeof SETTINGS_HOST>, ServiceOf<typeof AGENT_MODEL_SETTINGS_VIEW>>;
  readonly rosterModels: Covers<ServiceOf<typeof MODELS_HOST_PORT>, ServiceOf<typeof ROSTER_MODELS_VIEW>>;
  readonly spaceUsage: Covers<ServiceOf<typeof STATS_READ_MODEL_SERVICE>, ServiceOf<typeof SPACE_USAGE_VIEW>>;
  readonly evaluationEvolution: Covers<ServiceOf<typeof HARNESS_EVOLUTION_SERVICE>, ServiceOf<typeof EVALUATION_EVOLUTION_VIEW>>;
  readonly statsSessions: Covers<Sessions, ServiceOf<typeof STATS_SESSIONS_VIEW>>;
  readonly statsHost: Covers<SessionHost, ServiceOf<typeof STATS_HOST_VIEW>>;
  // session.runtime
  readonly checkpointSessions: Covers<Sessions, ServiceOf<typeof CHECKPOINT_SESSIONS_VIEW>>;
  readonly computerUseSessions: Covers<Sessions, ServiceOf<typeof COMPUTER_USE_SESSIONS_VIEW>>;
  readonly todoSessions: Covers<Sessions, ServiceOf<typeof TODO_SESSIONS_VIEW>>;
  readonly sideChatSessions: Covers<Sessions, ServiceOf<typeof SIDE_CHAT_SESSIONS_VIEW>>;
  readonly transcriptSessions: Covers<Sessions, ServiceOf<typeof TRANSCRIPT_SESSIONS_VIEW>>;
  readonly englishLearningSessions: Covers<Sessions, ServiceOf<typeof ENGLISH_LEARNING_SESSIONS_VIEW>>;
  readonly applicationSessions: Covers<Sessions, ServiceOf<typeof APPLICATION_SESSIONS_VIEW>>;
  readonly headlessSessions: Covers<Sessions, ServiceOf<typeof HEADLESS_SESSIONS_VIEW>>;
  readonly handSessions: Covers<Sessions, ServiceOf<typeof HAND_SESSIONS_VIEW>>;
  readonly harnessEngineerSessions: Covers<Sessions, ServiceOf<typeof HARNESS_ENGINEER_SESSIONS_VIEW>>;
  readonly toolSpaceSessions: Covers<Sessions, ServiceOf<typeof TOOL_SPACE_SESSIONS_VIEW>>;
  readonly spaceRemoteSessions: Covers<Sessions, ServiceOf<typeof SPACE_REMOTE_SESSIONS_VIEW>>;
  readonly rosterSessions: Covers<Sessions, ServiceOf<typeof ROSTER_SESSIONS_VIEW>>;
  // agent.runtime
  readonly applicationAgentRuntime: Covers<AgentRuntime, ServiceOf<typeof APPLICATION_AGENT_RUNTIME_VIEW>>;
  readonly headlessAgentRuntime: Covers<AgentRuntime, ServiceOf<typeof HEADLESS_AGENT_RUNTIME_VIEW>>;
  readonly harnessEngineerAgentRuntime: Covers<AgentRuntime, ServiceOf<typeof HARNESS_ENGINEER_AGENT_RUNTIME_VIEW>>;
  readonly rosterAgentRuntime: Covers<AgentRuntime, ServiceOf<typeof ROSTER_AGENT_RUNTIME_VIEW>>;
  readonly spaceTextsAgentRuntime: Covers<AgentRuntime, ServiceOf<typeof SPACE_TEXTS_RUNTIME_VIEW>>;
  // actspace.host.session
  readonly jsonlStorageHost: Covers<SessionHost, ServiceOf<typeof JSONL_STORAGE_HOST_VIEW>>;
  readonly shellSessionHost: Covers<SessionHost, ServiceOf<typeof SHELL_SESSION_HOST_VIEW>>;
  readonly pwshSessionHost: Covers<SessionHost, ServiceOf<typeof PWSH_SESSION_HOST_VIEW>>;
  readonly transcriptHost: Covers<SessionHost, ServiceOf<typeof TRANSCRIPT_HOST_VIEW>>;
  readonly evaluationHost: Covers<SessionHost, ServiceOf<typeof EVALUATION_HOST_VIEW>>;
  readonly harnessEngineerHost: Covers<SessionHost, ServiceOf<typeof HARNESS_ENGINEER_HOST_VIEW>>;
  readonly rosterHost: Covers<SessionHost, ServiceOf<typeof ROSTER_HOST_VIEW>>;
  readonly spaceHost: Covers<SessionHost, ServiceOf<typeof SPACE_HOST_VIEW>>;
  readonly localEntranceHost: Covers<SessionHost, ServiceOf<typeof LOCAL_ENTRANCE_HOST_VIEW>>;
  // actspace.host.agent
  readonly disclosureHost: Covers<AgentHost, ServiceOf<typeof DISCLOSURE_HOST_VIEW>>;
  readonly pluginEditsHost: Covers<AgentHost, ServiceOf<typeof PLUGIN_EDITS_HOST_VIEW>>;
  readonly harnessEngineerDiagnostic: Covers<AgentHost, ServiceOf<typeof HARNESS_ENGINEER_DIAGNOSTIC_VIEW>>;
  // 其它包拥有的服务
  readonly transcriptStorage: Covers<ServiceOf<typeof SESSION_STORAGE_SERVICE>, ServiceOf<typeof TRANSCRIPT_STORAGE_VIEW>>;
  readonly evaluationStorage: Covers<ServiceOf<typeof SESSION_STORAGE_SERVICE>, ServiceOf<typeof EVALUATION_STORAGE_VIEW>>;
  readonly loopCheckpoint: Covers<ServiceOf<typeof SESSION_CHECKPOINT_SERVICE>, ServiceOf<typeof LOOP_CHECKPOINT_VIEW>>;
  readonly applicationBrowserTools: Covers<ServiceOf<typeof BROWSER_TOOLS_SERVICE>, ServiceOf<typeof APPLICATION_BROWSER_TOOLS_VIEW>>;
  readonly applicationContextEngine: Covers<ServiceOf<typeof CONTEXT_ENGINE_SERVICE>, ServiceOf<typeof APPLICATION_CONTEXT_ENGINE_VIEW>>;
  readonly toolSpaceSpace: Covers<ServiceOf<typeof SPACE_SERVICE>, ServiceOf<typeof TOOL_SPACE_SPACE_VIEW>>;
  readonly toolSpaceDelivery: Covers<ServiceOf<typeof SPACE_SERVICE>, ServiceOf<typeof TOOL_SPACE_DELIVERY_VIEW>>;
  readonly toolSpaceBoard: Covers<ServiceOf<typeof SPACE_BOARD_SERVICE>, ServiceOf<typeof TOOL_SPACE_BOARD_VIEW>>;
  readonly toolSpaceRoster: Covers<ServiceOf<typeof ROSTER_SERVICE>, ServiceOf<typeof TOOL_SPACE_ROSTER_VIEW>>;
  readonly evaluationRoster: Covers<ServiceOf<typeof ROSTER_SERVICE>, ServiceOf<typeof EVALUATION_ROSTER_VIEW>>;
  // The subscription module is an optional Host capability: Space reads it with getService, never injects it.
  readonly spaceSubscription: Covers<ServiceOf<typeof SUBSCRIPTION_SERVICE>, ServiceOf<typeof SPACE_SUBSCRIPTION_VIEW>>;
  readonly spaceBoardHost: Covers<SessionHost, ServiceOf<typeof SPACE_BOARD_HOST_VIEW>>;
  // Optional for tool-space too: reply_external / propose_subscription / session_history read them with getService.
  readonly toolSpaceSubscription: Covers<ServiceOf<typeof SUBSCRIPTION_SERVICE>, ServiceOf<typeof TOOL_SPACE_SUBSCRIPTION_VIEW>>;
  readonly toolSpaceTranscript: Covers<ServiceOf<typeof SESSION_TRANSCRIPT_SERVICE>, ServiceOf<typeof TOOL_SPACE_TRANSCRIPT_VIEW>>;
  // Optional: the Space service decides whether a Space session accepts user writes; agent-service reads it with getService.
  readonly agentSessionAdmission: Covers<ServiceOf<typeof SPACE_SERVICE>, ServiceOf<typeof AGENT_SESSION_ADMISSION_VIEW>>;
  readonly rosterSpaces: Covers<ServiceOf<typeof SPACE_SERVICE>, ServiceOf<typeof ROSTER_SPACES_VIEW>>;
  readonly transcriptRoster: Covers<ServiceOf<typeof ROSTER_SERVICE>, ServiceOf<typeof TRANSCRIPT_ROSTER_VIEW>>;
};
