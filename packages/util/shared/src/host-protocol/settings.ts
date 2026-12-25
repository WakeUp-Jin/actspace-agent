import type {
  AppSettings, SettingsRevision, SettingsV4, SettingsV4ModelsPatch, SettingsV4Namespace,
} from "../settings";

/**
 * One owner per field (including optional fields). Nested records have the same owner
 * as their parent. version is the schema version on both sides, never a patch key.
 * Theme, accent and zoom already live outside SettingsV4 in the client.
 */
export const SETTINGS_OWNERS = {
  general: {
    performanceMonitoring: "client",
    showTurnCodeChanges: "client",
    simplifyThinking: "client",
    spaceMessageFlow: "client",
    defaultPermissionMode: "service",
    englishLearning: "client", // Only the last selection. The live target belongs to the plugin.
    personalization: "service",
    agentInstructions: "service",
    taskDefaults: "service",
    shortcuts: "client",
  },
  models: {
    connections: "service", definitions: "service", installed: "service",
    taskBindings: "service", overrides: "service", layersVersion: "service",
  },
  tools: {
    disabledTools: "service", bash: "service", showFileChangeStats: "client",
    deepseekFetchEnabled: "service", deepseekDeepSearchEnabled: "service",
    deepseekDocumentEnabled: "service", customPluginsDisabled: "service",
    computerUseVisualCursor: "service", plugins: "service", searchProviders: "service",
  },
  media: { speech: "service", imageGeneration: "service" },
  skills: { disabled: "service" },
  subagents: { routes: "service" },
  activity: { usage: "client" },
} as const satisfies {
  [N in Exclude<keyof SettingsV4, "version">]: Record<keyof SettingsV4[N], "client" | "service">;
};

type Owner = "client" | "service";
type OwnedKeys<N extends SettingsV4Namespace, O extends Owner> = {
  [K in keyof typeof SETTINGS_OWNERS[N]]: (typeof SETTINGS_OWNERS)[N][K] extends O ? K : never
}[keyof typeof SETTINGS_OWNERS[N]] & keyof SettingsV4[N];

type OwnedSettings<O extends Owner> = {
  version: 4;
} & {
  [N in SettingsV4Namespace as OwnedKeys<N, O> extends never ? never : N]:
    Pick<SettingsV4[N], OwnedKeys<N, O>>;
};

export type ServiceSettingsV4 = OwnedSettings<"service">;
export type ClientSettingsV4 = OwnedSettings<"client">;
export type ServiceAppSettings = Omit<AppSettings, "shortcuts">;
export type ServiceSettingsNamespace = Exclude<keyof ServiceSettingsV4, "version">;
export type ClientSettingsNamespace = Exclude<keyof ClientSettingsV4, "version">;

export type ExpectedRevision = { readonly expectedRevision: SettingsRevision };
type Snapshot<T> = { readonly version: 4; readonly revision: SettingsRevision; readonly settings: T };
type Update<T> = ExpectedRevision & {
  [N in Exclude<keyof T, "version">]: {
    namespace: N;
    patch: N extends "models" ? SettingsV4ModelsPatch : Partial<T[N]>;
  }
}[Exclude<keyof T, "version">];
type Saved<T> =
  | { ok: true; snapshot: Snapshot<T> }
  | { ok: false; code: "revision_conflict"; latest: Snapshot<T>; message: string };

export type ServiceSettingsSnapshot = Snapshot<ServiceSettingsV4>;
export type ServiceSettingsUpdate = Update<ServiceSettingsV4>;
export type ServiceSettingsUpdateResult = Saved<ServiceSettingsV4>;
export type ServiceSettingsChanged = {
  revision: SettingsRevision;
  changedNamespaces: ServiceSettingsNamespace[];
};
export type ClientSettingsSnapshot = Snapshot<ClientSettingsV4>;
export type ClientSettingsUpdate = Update<ClientSettingsV4>;
export type ClientSettingsUpdateResult = Saved<ClientSettingsV4>;
/** Held by the desktop adapter before it projects the combined renderer view. */
export type SettingsSaveResults =
  | { service: ServiceSettingsUpdateResult; client?: ClientSettingsUpdateResult }
  | { client: ClientSettingsUpdateResult; service?: ServiceSettingsUpdateResult };
