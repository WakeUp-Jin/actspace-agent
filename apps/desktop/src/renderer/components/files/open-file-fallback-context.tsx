import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { OpenFileFallbackDialog, type OpenFileFallbackTarget } from "./OpenFileFallbackDialog";
import { openSessionAttachment, type OpenSessionAttachment } from "./open-session-attachment";
import { openWorkspacePath, type OpenWorkspacePath } from "./open-workspace-path";

const OpenFileFallbackContext = createContext<{ openPath: OpenWorkspacePath; openAttachment: OpenSessionAttachment } | null>(null);

/**
 * 挂在工作台里：向下提供 `useOpenWorkspacePath()` 和 `useOpenSessionAttachment()`，系统打不开文件（`no_app`）时弹兜底对话框。
 * 调用方拿到 `no_app` 不需要再提示，只需要处理 `error`。
 */
export function OpenFileFallbackProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<OpenFileFallbackTarget | null>(null);
  const open = useCallback<OpenWorkspacePath>(async (input) => {
    const result = await openWorkspacePath(input);
    if (result.ok === false && result.reason === "no_app") {
      setTarget({ kind: "workspace", workspaceRoot: input.workspaceRoot, relativePath: result.relativePath });
    }
    return result;
  }, []);
  const openAttachment = useCallback<OpenSessionAttachment>(async (input) => {
    const result = await openSessionAttachment(input);
    if (result.ok === false && result.reason === "no_app") setTarget({ kind: "attachment", ...input });
    return result;
  }, []);
  const value = useMemo(() => ({ openPath: open, openAttachment }), [open, openAttachment]);
  return (
    <OpenFileFallbackContext.Provider value={value}>
      {children}
      {target ? <OpenFileFallbackDialog key={target.kind === "workspace" ? `${target.workspaceRoot}\u0000${target.relativePath}` : `${target.sessionId}\u0000${target.artifactId}`} target={target} onClose={() => setTarget(null)} /> : null}
    </OpenFileFallbackContext.Provider>
  );
}

/** 没有 Provider（单测、独立挂载）时退回不带对话框的路由，`no_app` 由调用方自己处理。 */
export function useOpenWorkspacePath(): OpenWorkspacePath {
  return useContext(OpenFileFallbackContext)?.openPath ?? openWorkspacePath;
}

export function useOpenSessionAttachment(): OpenSessionAttachment {
  return useContext(OpenFileFallbackContext)?.openAttachment ?? openSessionAttachment;
}
