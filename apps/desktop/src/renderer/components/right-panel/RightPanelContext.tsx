import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import type { TurnChanges } from "../turn-tail/turn-tail-data";
import { latestStashedDocsPath, stashDocsDraft, type StashedDocsDraft } from "./docs/docs-draft-store";
import { ancestorDirs, type DocsFilter } from "./docs/docs-tree-model";
import { rememberPanel } from "./panel-history";

/**
 * 右侧面板的 Tab 模型。`id` 同时是去重 key：用稳定 id（如 `context`、`docs`、
 * `file:<相对路径>`）打开同一对象时只更新内容并聚焦，不重复堆 Tab。
 *
 * 工作区文件类 Tab 额外带一组**新鲜度**字段（`mtimeMs` / `size` / `isStale` / `truncated`）。
 * 文件内容是打开那一刻的快照，磁盘随后可能被 Agent、外部编辑器或 git 改掉，
 * 所以必须能判断「手里这份是不是过期了」。检测机制见 `useFileFreshness.ts`。
 */
export type WorkspaceFileTarget = { workspaceRoot?: string; hostId?: string };

export type WorkspaceFileMeta = WorkspaceFileTarget & {
  relativePath?: string;
  /** 仅供显示的远端路径。不能据此调用本机文件接口。 */
  displayPath?: string;
  /** 读取时的 mtime（epoch 毫秒），用于与磁盘现值比对。 */
  mtimeMs?: number;
  /** 读取时的文件字节数（磁盘完整大小，不因截断变小）。 */
  size?: number;
  /** 内容只是文件的前一段（超过 main 侧文本上限）。 */
  truncated?: boolean;
  /** 磁盘上已变化，当前内容已过期，等用户显式重新加载。 */
  isStale?: boolean;
  /** 读不到这个文件（不存在或越界），外部应用同样打不开。 */
  unavailable?: boolean;
};

export type RightPanelTab = { id: string } & (
  | ({ kind: "image"; title: string; src: string } & WorkspaceFileMeta)
  | ({ kind: "text"; title: string; content: string } & WorkspaceFileMeta)
  // focus：从对话卡片、通知行、工具行（看对话）或轨迹详情「查看轨迹」打开时定位到这个子智能体并停在指定视图。
  | { kind: "subagents"; title: string; sessionId: string; focus?: SubagentFocus }
  // focus：从 bash 行的「后台」标签打开时选中这条命令；revision 每次点击递增，让已打开的 Tab 再次定位。
  | { kind: "backgroundTasks"; title: string; sessionId: string; focus?: BackgroundTaskFocus }
  | { kind: "context"; title: string }
  // 「文档」面板：只有一个 Tab（id 固定为 `docs`）。select 是「打开并选中这篇」的一次性请求，openTab 消费后不会存进 Tab；
  // line（1 起始）随 select 一起，文档读完后滚到该行并选中整行，只对 Markdown 有意义。
  | { kind: "docs"; title: string; select?: string; line?: number }
  // 某一轮的改动快照（轮尾改动卡点开）；index 是要选中的文件，revision 每次点击递增，让同一 Tab 重新跳到该文件。
  | { kind: "turnReview"; title: string; changes: TurnChanges; index: number; revision: number; sessionId: string | null; workspaceRoot?: string }
  // 侧边对话：只在它的主会话下显示。继承轮数等打开时才知道的事实随 tab 带着，重新打开时由会话窗口推算。
  | { kind: "sideChat"; title: string; sessionId: string; parentSessionId: string; inheritedTurnCount?: number; runningTurnExcluded?: boolean }
);

/** 打开右侧「子 Agent」并选中一个子智能体（`agentId`，老会话是子会话 id）；`revision` 让同一个目标能再次触发。 */
export type SubagentFocus = { agentId: string; view: "chat" | "trajectory"; revision: number };
export type BackgroundTaskFocus = { taskId: string; revision: number };

export type RightPanelTabKind = RightPanelTab["kind"];

const FILE_TAB_KINDS: ReadonlySet<RightPanelTabKind> = new Set<RightPanelTabKind>(["image", "text"]);

/**
 * 是否「工作区文件 Tab」：带工作区相对路径的文件类视图（本机图片、读取失败说明）。
 * Markdown 不再有文件 Tab，统一在「文档」面板里打开。
 * 用它决定是否显示文件操作栏（路径、过期提示、外部打开）。
 */
export function isWorkspaceFileTab(tab: RightPanelTab | null | undefined): boolean {
  if (!tab) return false;
  if (FILE_TAB_KINDS.has(tab.kind)) {
    return typeof (tab as WorkspaceFileMeta).relativePath === "string"
      && ((tab as WorkspaceFileMeta).relativePath as string).length > 0;
  }
  return false;
}

/** 工作区文件 Tab 的稳定 id，renderer 各处必须用同一个函数生成，避免拼错导致去重失效。 */
export function workspaceFileTabId(relativePath: string, target?: WorkspaceFileTarget): string {
  return target ? `file:${JSON.stringify([target.hostId ?? "local", target.workspaceRoot ?? null, relativePath])}` : `file:${relativePath}`;
}

/** 「文档」面板当前打开的那一篇：原文、草稿和读盘时的新鲜度基线。 */
export type DocsDocState = StashedDocsDraft & {
  relativePath: string;
  status: "loading" | "ready" | "error";
  /** status 为 error 时给用户看的说明。 */
  message?: string;
  /** 文件超过读取上限，内容只是前一段：源码只读，避免保存时丢掉后半部分。 */
  truncated: boolean;
  /** 磁盘上已变化，等用户显式重新加载。 */
  isStale: boolean;
};

export type DocsMode = "preview" | "source";

/** 「打开并滚到某行」的一次性请求：`id` 每次递增，让同一行再次打开也能重新触发。 */
export type DocsPendingLine = { path: string; line: number; id: number };

/** 有未保存的改动：截断文件只读，不会有草稿。 */
export function isDocsDocDirty(doc: DocsDocState | null | undefined): boolean {
  return Boolean(doc && doc.status === "ready" && !doc.truncated && doc.draft !== doc.original);
}

/** 最近一次取回的 Markdown 清单（属于 `root`）。 */
export type DocsListing = {
  root: string; files: readonly string[]; truncated: boolean; source: "git" | "walk";
  /** 截断时没走完的顶层目录。 */
  incompleteDirs?: readonly string[];
  /** 这份清单是用户点「继续加载」后用放大的上限取的；之后的刷新沿用。 */
  expanded?: boolean;
};

export type RightPanelContextValue = {
  isOpen: boolean;
  tabs: RightPanelTab[];
  activeTabId: string | null;
  activeTab: RightPanelTab | null;
  openTab: (tab: RightPanelTab) => void;
  /** Space 文件在读取前登记请求。双击复用首次读取，返回 null 代表不用再读。来源卸载后只能在后台保留。 */
  beginFileOpen?: (source: string, keep: boolean) => ((tab: RightPanelTab, backgroundOnly?: boolean) => void) | null;
  closeTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  /** 把某个工作区文件 Tab 标记为「磁盘已变化」；不存在该 Tab 时静默忽略。 */
  markFileTabStale: (relativePath: string, target?: WorkspaceFileTarget) => void;
  /** 用重新读盘的结果替换 Tab 内容（同时清掉 stale 标记）。 */
  replaceTab: (tab: RightPanelTab) => void;
  /**
   * 「文档」面板的状态（见 `front-文档面板规范.md`）。
   *
   * 必须放在 Provider：面板会随切换标签、收起右栏反复卸载，草稿、选中文件和展开层级留在组件里就会丢。
   */
  docsSelectedPath: string | null;
  /** 选中一篇文档（树点击、交付卡 / 聊天链接）。有未保存草稿时先弹「保存 / 不保存 / 取消」。`line` 见 `DocsPendingLine`。 */
  selectDocsPath: (path: string | null, line?: number) => void;
  /** 等待文档读完后滚到某行的请求；编辑器处理完调 `clearDocsPendingLine`。 */
  docsPendingLine: DocsPendingLine | null;
  clearDocsPendingLine: () => void;
  docsDoc: DocsDocState | null;
  /** 同步读取最新的文档状态（含还没渲染出来的草稿）：⌘S 紧跟在输入之后时，渲染里的值可能还是旧的。 */
  getDocsDoc: () => DocsDocState | null;
  setDocsDoc: (update: DocsDocState | null | ((current: DocsDocState | null) => DocsDocState | null)) => void;
  /** 预览 / 源码；每次打开新文档重置为预览。 */
  docsMode: DocsMode;
  setDocsMode: (mode: DocsMode) => void;
  docsTreeCollapsed: boolean;
  toggleDocsTreeCollapsed: () => void;
  /** 右栏展开到盖住聊天区，用于专心阅读。 */
  docsExpanded: boolean;
  toggleDocsExpanded: () => void;
  docsFilter: DocsFilter;
  setDocsFilter: (filter: DocsFilter) => void;
  /** 展开的文件夹（相对路径），换工作区时清空。 */
  expandedDirs: ReadonlySet<string>;
  toggleDir: (relativePath: string) => void;
  docsListing: DocsListing | null;
  setDocsListing: (listing: DocsListing | null) => void;
  /** 暂存草稿的归属：普通会话是空串，Space 的每个标签各一个，互相取不到。 */
  draftScope: string;
  /** 递增即让文档面板重新取 Markdown 清单。 */
  docsRefreshKey: number;
  refreshDocs: () => void;
  /**
   * 告知文档面板当前的工作区根。根变了才清空选中、草稿、展开层级和清单（旧的属于另一个根）。
   * 「上次的根」记在 Provider 里：面板会反复挂载卸载，记在组件里每次重挂都会误判成换根。
   */
  syncDocsRoot: (workspaceRoot: string | undefined) => void;
  /** 有未保存草稿时先问用户，确认离开（保存或丢弃）后才执行 `run`；没有草稿直接执行。 */
  requestDocsLeave: (run: () => void) => void;
  docsPendingLeave: { run: () => void } | null;
  clearDocsPendingLeave: () => void;
  /** 关闭「文档」且有草稿时先问用户。回退时只选当前会话能显示的面板。 */
  requestCloseTab: (id: string, visibleIds?: readonly string[]) => void;
};

const RightPanelStateContext = createContext<RightPanelContextValue | null>(null);

export type RightPanelStore = {
  getValue: () => RightPanelContextValue;
  subscribe: (listener: () => void) => () => void;
};

type PreviewOptions = { replaceId?: string; background?: boolean };
type FilePreview = Extract<RightPanelTab, { kind: "image" | "text" }>;

type RightPanelState = {
  isOpen: boolean;
  tabs: RightPanelTab[];
  activeTabId: string | null;
  expandedDirs: ReadonlySet<string>;
  docsSelectedPath: string | null;
  docsDoc: DocsDocState | null;
  docsMode: DocsMode;
  docsPendingLine: DocsPendingLine | null;
  docsTreeCollapsed: boolean;
  docsExpanded: boolean;
  docsFilter: DocsFilter;
  docsListing: DocsListing | null;
  docsRefreshKey: number;
  docsPendingLeave: { run: () => void } | null;
};

/**
 * 一套右栏状态。放在组件外面，是因为 Space 每个标签各记一套（`space/model/space-right-panel.ts`），
 * 切标签、离开 Space 页时组件都卸载了，草稿和打开的标签不能跟着丢。普通会话只有 Provider 自己建的那一套。
 */
export function createRightPanelStore({ initialTabs, initialOpen = false, draftScope = "" }: {
  initialTabs?: RightPanelTab[];
  initialOpen?: boolean;
  draftScope?: string;
} = {}): RightPanelStore & { putPreview: (tab: FilePreview, options?: PreviewOptions) => void } {
  const tabs = initialTabs ?? [];
  let recent: readonly string[] = [];
  let state: RightPanelState = {
    isOpen: initialOpen,
    tabs,
    activeTabId: tabs[0]?.id ?? null,
    expandedDirs: new Set<string>(),
    docsSelectedPath: null,
    docsDoc: null,
    docsMode: "preview",
    docsPendingLine: null,
    docsTreeCollapsed: false,
    docsExpanded: false,
    docsFilter: "all",
    docsListing: null,
    docsRefreshKey: 0,
    docsPendingLeave: null,
  };
  const listeners = new Set<() => void>();
  let snapshot: RightPanelContextValue | null = null;
  let pendingLineId = 0;
  // known=false 表示还没有任何面板挂载过，此时同步根不算「换根」，不该触发清空。
  let docsRoot: { known: boolean; root: string | undefined } = { known: false, root: undefined };

  /** 和 `useState` 的 setter 同形；写入立刻可读（离开前的未保存判断要看到最新草稿）。 */
  const setter = <K extends keyof RightPanelState>(key: K) => (update: RightPanelState[K] | ((current: RightPanelState[K]) => RightPanelState[K])) => {
    const next = typeof update === "function" ? (update as (current: RightPanelState[K]) => RightPanelState[K])(state[key]) : update;
    if (Object.is(next, state[key])) return;
    state = { ...state, [key]: next };
    snapshot = null;
    for (const listener of [...listeners]) listener();
  };
  const setIsOpen = setter("isOpen");
  const setTabs = setter("tabs");
  const setActiveTabId = setter("activeTabId");
  const setExpandedDirs = setter("expandedDirs");
  const setDocsSelectedPath = setter("docsSelectedPath");
  const setDocsDoc = setter("docsDoc");
  const setDocsMode = setter("docsMode");
  const setDocsPendingLine = setter("docsPendingLine");
  const setDocsTreeCollapsed = setter("docsTreeCollapsed");
  const setDocsExpanded = setter("docsExpanded");
  const setDocsFilter = setter("docsFilter");
  const setDocsListing = setter("docsListing");
  const setDocsRefreshKey = setter("docsRefreshKey");
  const setDocsPendingLeave = setter("docsPendingLeave");

  const getDocsDoc = () => state.docsDoc;
  const clearDocsPendingLine = () => setDocsPendingLine(null);

  const selectDocsPath = (path: string | null, line?: number) => {
    const current = state.docsDoc;
    const requestLine = () => {
      if (path && line !== undefined && Number.isFinite(line) && line >= 1) {
        pendingLineId += 1;
        setDocsPendingLine({ path, line: Math.trunc(line), id: pendingLineId });
      } else {
        setDocsPendingLine(null);
      }
    };
    const apply = () => {
      requestLine();
      setDocsSelectedPath(path);
      setDocsDoc(null);
      setDocsMode("preview");
      if (path) {
        setExpandedDirs((dirs) => {
          const missing = ancestorDirs(path).filter((dir) => !dirs.has(dir));
          return missing.length === 0 ? dirs : new Set([...dirs, ...missing]);
        });
      }
    };
    if (isDocsDocDirty(current)) {
      // 同一篇不动它（草稿还在）；换到另一篇要先问。
      if (path === current?.relativePath) {
        // 草稿还在，不重读；带行号的请求仍要滚过去。
        requestLine();
        return;
      }
      setDocsPendingLeave({ run: apply });
      return;
    }
    apply();
  };

  const setActiveTab = (id: string) => {
    if (id !== state.activeTabId) recent = rememberPanel(recent, state.activeTabId);
    setActiveTabId(id);
    setIsOpen(true);
  };

  const putTab = (tab: RightPanelTab, { replaceId, background }: PreviewOptions = {}) => {
    // 「打开并选中」是一次性请求，不存进 Tab，免得 Tab 重放时重复选中。
    const stored: RightPanelTab = tab.kind === "docs" && (tab.select !== undefined || tab.line !== undefined) ? { id: tab.id, kind: "docs", title: tab.title } : tab;
    setTabs((current) => {
      const existingIndex = current.findIndex((item) => item.id === (replaceId ?? stored.id));
      if (existingIndex === -1) {
        return [...current, stored];
      }
      const next = current.slice();
      next[existingIndex] = stored;
      return next;
    });
    if (background) return;
    setActiveTab(stored.id);
    if (replaceId) recent = recent.filter((id) => id !== replaceId);
    if (tab.kind === "docs" && tab.select !== undefined) selectDocsPath(tab.select, tab.line);
  };

  const openTab = (tab: RightPanelTab) => putTab(tab);

  const replaceTab = (tab: RightPanelTab) => {
    setTabs((current) => {
      const index = current.findIndex((item) => item.id === tab.id);
      if (index === -1) return current;
      const next = current.slice();
      next[index] = tab;
      return next;
    });
  };

  const markFileTabStale = (relativePath: string, target?: WorkspaceFileTarget) => {
    const id = workspaceFileTabId(relativePath, target);
    setTabs((current) => {
      const index = current.findIndex((item) => item.id === id);
      if (index === -1) return current;
      const target = current[index];
      if (!FILE_TAB_KINDS.has(target.kind) || (target as WorkspaceFileMeta).isStale) {
        return current;
      }
      const next = current.slice();
      next[index] = { ...target, isStale: true } as RightPanelTab;
      return next;
    });
  };

  const closeTab = (id: string, visibleIds?: readonly string[]) => {
    const next = state.tabs.filter((tab) => tab.id !== id);
    if (next.length === state.tabs.length) return;
    recent = recent.filter((item) => item !== id);
    if (state.activeTabId === id) {
      const visible = new Set(visibleIds ?? state.tabs.map((tab) => tab.id));
      const candidates = state.tabs.filter((tab) => tab.id === id || visible.has(tab.id));
      const index = candidates.findIndex((tab) => tab.id === id);
      const previous = recent.find((item) => visible.has(item));
      setActiveTabId(previous ?? candidates[index + 1]?.id ?? candidates[index - 1]?.id ?? null);
    }
    setTabs(next);
  };

  const openPanel = () => setIsOpen(true);
  const closePanel = () => setIsOpen(false);
  const togglePanel = () => setIsOpen((open) => !open);

  const toggleDocsTreeCollapsed = () => setDocsTreeCollapsed((collapsed) => !collapsed);
  const toggleDocsExpanded = () => setDocsExpanded((expanded) => !expanded);

  const toggleDir = (relativePath: string) => {
    setExpandedDirs((current) => {
      const next = new Set(current);
      if (next.has(relativePath)) next.delete(relativePath);
      else next.add(relativePath);
      return next;
    });
  };

  const refreshDocs = () => setDocsRefreshKey((key) => key + 1);

  const syncDocsRoot = (nextRoot: string | undefined) => {
    const current = docsRoot;
    if (current.known && current.root === nextRoot) return;
    docsRoot = { known: true, root: nextRoot };
    if (!current.known) return;
    // 未保存的草稿不能随换根丢掉：先暂存，切回同一个根时恢复。
    const leaving = state.docsDoc;
    if (current.root && leaving && leaving.status === "ready" && isDocsDocDirty(leaving)) {
      stashDocsDraft(draftScope + current.root, leaving.relativePath, { original: leaving.original, draft: leaving.draft, format: leaving.format, mtimeMs: leaving.mtimeMs, size: leaving.size });
    }
    // 新根下如果有暂存的草稿，直接重新选中那一篇（读盘后由 use-docs-draft 套回草稿）。
    const restorePath = nextRoot ? latestStashedDocsPath(draftScope + nextRoot) : null;
    setExpandedDirs(new Set<string>(restorePath ? ancestorDirs(restorePath) : []));
    setDocsSelectedPath(restorePath);
    setDocsDoc(null);
    setDocsMode("preview");
    setDocsListing(null);
    setDocsPendingLeave(null);
    setDocsPendingLine(null);
    setDocsRefreshKey((key) => key + 1);
  };

  const requestDocsLeave = (run: () => void) => {
    if (isDocsDocDirty(state.docsDoc)) setDocsPendingLeave({ run });
    else run();
  };
  const clearDocsPendingLeave = () => setDocsPendingLeave(null);

  const requestCloseTab = (id: string, visibleIds?: readonly string[]) => {
    if (id !== "docs") {
      closeTab(id, visibleIds);
      return;
    }
    requestDocsLeave(() => {
      setDocsDoc(null);
      setDocsExpanded(false);
      closeTab(id, visibleIds);
    });
  };

  const build = (): RightPanelContextValue => ({
    isOpen: state.isOpen,
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    activeTab: state.tabs.find((tab) => tab.id === state.activeTabId) ?? null,
    openTab,
    closeTab,
    setActiveTab,
    openPanel,
    closePanel,
    togglePanel,
    markFileTabStale,
    replaceTab,
    docsSelectedPath: state.docsSelectedPath,
    selectDocsPath,
    docsPendingLine: state.docsPendingLine,
    clearDocsPendingLine,
    docsDoc: state.docsDoc,
    setDocsDoc,
    getDocsDoc,
    docsMode: state.docsMode,
    setDocsMode,
    docsTreeCollapsed: state.docsTreeCollapsed,
    toggleDocsTreeCollapsed,
    docsExpanded: state.docsExpanded,
    toggleDocsExpanded,
    docsFilter: state.docsFilter,
    setDocsFilter,
    expandedDirs: state.expandedDirs,
    toggleDir,
    docsListing: state.docsListing,
    setDocsListing,
    docsRefreshKey: state.docsRefreshKey,
    refreshDocs,
    syncDocsRoot,
    requestDocsLeave,
    docsPendingLeave: state.docsPendingLeave,
    clearDocsPendingLeave,
    requestCloseTab,
    draftScope,
  });

  return {
    putPreview: putTab,
    getValue: () => (snapshot ??= build()),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** 把一套现成的右栏状态交给下面的组件（它们一律用 `useRightPanel()`）。 */
export function RightPanelStoreProvider({ store, children }: { store: RightPanelStore; children: ReactNode }) {
  const value = useSyncExternalStore(store.subscribe, store.getValue, store.getValue);
  return <RightPanelStateContext.Provider value={value}>{children}</RightPanelStateContext.Provider>;
}

export function RightPanelProvider({
  children,
  initialTabs,
  initialOpen = false,
}: {
  children: ReactNode;
  initialTabs?: RightPanelTab[];
  initialOpen?: boolean;
}) {
  const [store] = useState(() => createRightPanelStore({ initialTabs, initialOpen }));
  return <RightPanelStoreProvider store={store}>{children}</RightPanelStoreProvider>;
}

export function useRightPanel(): RightPanelContextValue {
  const value = useContext(RightPanelStateContext);
  if (!value) {
    throw new Error("useRightPanel must be used within a RightPanelProvider");
  }
  return value;
}
