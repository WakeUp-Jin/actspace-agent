/** Wire shapes are decoded once at the JSON boundary; optional payloads still use record(). */
export interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}
export interface ClaudeBlock {
  type: string;
  text?: string;
  thinking?: string;
  id: string;
  name: string;
  input: unknown;
  tool_use_id: string;
  is_error?: boolean;
  content?: string | ClaudeBlock[];
}
export interface ClaudeAssistant {
  id: string;
  model?: string;
  content?: ClaudeBlock[];
  usage?: ClaudeUsage;
}
export interface ClaudeEvent {
  type: string;
  message?: ClaudeAssistant;
  index?: number;
  content_block?: ClaudeBlock;
  delta?: { type?: string; text: string };
  usage?: ClaudeUsage;
}
export interface ClaudeRequest {
  subtype: string;
  tool_use_id?: string;
  tool_name?: string;
  input: unknown;
}
export interface ClaudeResponse {
  request_id: string;
  subtype: string;
  response: unknown;
  error?: unknown;
}
/** `initialize` 回包 `models` 里的一项。 */
export interface ClaudeModelInfo {
  value?: unknown;
  displayName?: unknown;
  description?: unknown;
  supportsEffort?: unknown;
  supportedEffortLevels?: unknown;
}
export interface ClaudeMessage {
  type: string;
  response?: ClaudeResponse;
  request?: ClaudeRequest;
  request_id: string;
  parent_tool_use_id?: string;
  event?: ClaudeEvent;
  message?: ClaudeAssistant;
  errors?: string[];
  result?: string;
  subtype?: string;
  is_error?: boolean;
}
export interface CodexItem {
  id: string;
  type: string;
  text?: string;
  status?: string;
  error?: unknown;
  exitCode?: number | null;
  aggregatedOutput?: string;
  output?: unknown;
  result?: unknown;
  content?: unknown;
  changes?: unknown;
}
export interface CodexTurn {
  id: string;
  status?: string;
  error?: { message?: string };
}
export interface CodexParams {
  threadId?: string;
  turnId?: string;
  item?: CodexItem;
  turn?: CodexTurn;
  itemId: string;
  delta: string;
  command?: string | string[];
  willRetry?: boolean;
  error?: { message?: string };
  tokenUsage?: { last?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } };
}
export interface CodexMessage {
  id?: string | number;
  method?: string;
  params?: CodexParams;
  result?: unknown;
  error?: unknown;
}
export interface CodexThreadResponse {
  thread?: { id?: string; path?: string };
  model?: string;
}
export interface CodexModel {
  id: string;
  model?: string;
  displayName?: string;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  defaultReasoningEffort?: string;
}
export interface CodexModelResponse {
  data?: CodexModel[];
  nextCursor?: string | null;
}
