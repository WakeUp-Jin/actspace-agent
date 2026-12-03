export type ContextFilesConfig = {
  readonly bundles?: readonly { readonly name: string; readonly artifactId: string }[];
  readonly residentLimit?: number;
};
export const DEFAULT_CONTEXT_FILES_CONFIG: ContextFilesConfig = Object.freeze({ bundles: Object.freeze([]) });
