/**
 * State this package keeps once per process, shared by every copy of it: a plugin's copy bundles its own code, so a
 * module-level collection would be a second one, and two copies could run git in the same repository at once. The key
 * is `Symbol.for`, so each copy finds what the first one made. The shape behind a name never changes.
 */
export function processState<T>(name: string, create: () => T): T {
  const store = globalThis as unknown as Record<symbol, unknown>;
  const key = Symbol.for(`actspace.harness-repo.${name}`);
  if (!(key in store)) store[key] = create();
  return store[key] as T;
}
