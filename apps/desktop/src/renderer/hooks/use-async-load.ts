import { useCallback, useEffect, useRef, useState } from "react";

/** 一次读取的三种状态：加载中、读取失败（带后端的中文原因）、已读到。 */
export type LoadState<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly value: T };

/** 取出给用户看的原因：`SpaceCallError` 和普通 Error 的 message 都是中文原因，直接用。 */
export function describeFailure(error: unknown, fallback = "请稍后重试。"): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

/**
 * 进入界面时读一次，`reload` 重读（加载中状态只在第一次出现，之后重读保留旧内容，避免闪烁）。
 * `deps` 变了就重新读；卸载后到达的结果丢弃。
 */
export function useAsyncLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): {
  readonly state: LoadState<T>;
  readonly reload: () => void;
  /** 本地改了就直接换掉（例如收到实时推送），不再请求。 */
  readonly replace: (next: T | ((previous: T) => T)) => void;
} {
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });
  const sequence = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const run = useCallback((resetToLoading: boolean) => {
    const mine = ++sequence.current;
    if (resetToLoading) setState({ status: "loading" });
    loadRef.current().then(
      (value) => { if (mine === sequence.current) setState({ status: "ready", value }); },
      (error: unknown) => { if (mine === sequence.current) setState({ status: "error", message: describeFailure(error) }); },
    );
  }, []);

  // 依赖变了：当作新的读取，回到加载中。依赖由调用方给，biome 没法静态核对。
  useEffect(() => {
    run(true);
    return () => { sequence.current += 1; };
    // biome-ignore lint/correctness/useExhaustiveDependencies: deps 由调用方传入
  }, deps);

  const reload = useCallback(() => run(false), [run]);
  const replace = useCallback((next: T | ((previous: T) => T)) => {
    setState((current) => {
      if (current.status !== "ready") return current;
      return { status: "ready", value: typeof next === "function" ? (next as (previous: T) => T)(current.value) : next };
    });
  }, []);
  return { state, reload, replace };
}
