import type { ComposerModelControl } from "./use-composer-model";
import type { ReactNode } from "react";
import type {
  ChatAttachmentIssue,
  ComposerAttachment,
  ComposerMode,
  ComposerReferenceIssue,
  ContextState,
  ContextUsageSnapshot,
  FileReference,
  ModelReasoningEffort,
  ModelSpeed,
  ModelSelectionId,
  ResponseAnnotationReference,
  SessionRunLocation,
  UsableModelView,
  WorkspaceGitContext,
} from "@actspace/shared";
import type { MessageQueueControls } from "./MessageQueueTray";
import type { ReviewStripSummary } from "./ReviewStrip";

// 09 T30：Composer 对外的类型。Composer.tsx 原样 re-export，调用方和测试仍从 "components/Composer" 导入。

export type ComposerSendOptions = {
  mode: ComposerMode;
  selectedSkills: string[];
  attachments?: ComposerAttachment[];
  fileReferences?: FileReference[];
  responseAnnotations?: ResponseAnnotationReference[];
} & (
  | { model: ModelSelectionId; thinkingEnabled: boolean; speed?: ModelSpeed; reasoningEffort?: ModelReasoningEffort }
  // 外部引擎和服务器 Agent 由名册或对端选模型，输入框不提供本机模型选项。
  | { model?: never; thinkingEnabled?: never; speed?: never; reasoningEffort?: never }
);

export type ComposerWorkspaceOption = {
  value: string;
  label: string;
  workspaceId?: string;
};

/** 本机的 Git 状态、分支和运行位置。运行目标本身（本机 / 远端、能力、是否锁定）从 RunTargetContext 读（15 T6）。 */
export type ComposerExecutionContext = {
  gitContext: WorkspaceGitContext | null;
  selectedBranch?: string;
  runLocation: SessionRunLocation;
  onSelectBranch?: (branch: string) => void;
  onSelectRunLocation?: (location: SessionRunLocation) => void;
  onUseExistingWorkspace?: () => void;
  onCreateWorkspaceFolder?: (name: string) => void;
};

export type ComposerDraftRestore = {
  id: number;
  sessionId: string;
  text: string;
  attachments?: ComposerAttachment[];
  fileReferences?: FileReference[];
  responseAnnotations?: ResponseAnnotationReference[];
  error?: string;
  attachmentIssue?: ChatAttachmentIssue;
  referenceIssue?: ComposerReferenceIssue;
};

export type ComposerDraftReader = (draftKey: string) => string;
export type ComposerDraftWriter = (draftKey: string, text: string) => void;
export type ComposerAttachmentDraftReader = (draftKey: string) => ComposerAttachment[];
export type ComposerAttachmentDraftWriter = (draftKey: string, attachments: ComposerAttachment[]) => void;
export type ComposerReviewSummary = ReviewStripSummary;

export type ComposerSurface = "followup" | "initial";

export type ComposerProps = ComposerModelControl & {
  contextSnapshot: ContextUsageSnapshot | null;
  contextState?: ContextState | null;
  sessionId?: string | null;
  isStreaming?: boolean;
  isAborting?: boolean;
  /** 上下文压缩进行中；自动压缩可随 Agent 取消，独立操作由 onAbort 能力决定。 */
  isCompacting?: boolean;
  /** 提供时运行中仍可输入：发送进入队列，托盘显示在输入框上方。 */
  messageQueue?: MessageQueueControls;
  pendingSubmissions?: ReactNode;
  /** 输入框上方的一次性状态提示（由上层负责定时清除）。 */
  statusNotice?: string | null;
  onSend?: (text: string, options: ComposerSendOptions) => void | Promise<void>;
  /** 仅本机主会话可选窗，先创建持久会话并确认当前模型。 */
  prepareComputerUse?: (options: ComposerSendOptions) => Promise<string>;
  /** `/side 问题`：开一个侧边对话并把问题发过去。不传时没有 /side。 */
  onOpenSideChat?: (question: string, options: ComposerSendOptions) => Promise<void>;
  onAbort?: () => void;
  surface?: ComposerSurface;
  /** 来自设置页的默认模型；首次到达时同步选中，用户手动选过后不再覆盖。 */
  defaultModelId?: ModelSelectionId;
  /** 会话级当前模型；提供时由上层持有，避免 initial/followup Composer 切换时丢选择。 */
  selectedModelId?: ModelSelectionId;
  onSelectedModelChange?: (modelId: ModelSelectionId) => void;
  mode?: ComposerMode;
  onModeChange?: (mode: ComposerMode) => void | Promise<void>;
  selectedSkills?: string[];
  onSelectedSkillsChange?: (skills: string[]) => void;
  onOpenAttachmentPreview?: (attachment: ComposerAttachment) => void;
  /** 提供时 Context 弹窗显示「展开完整视图」按钮，点击在右侧面板打开 Context Tab。 */
  onExpandContext?: () => void;
  workspaceOptions?: ComposerWorkspaceOption[];
  selectedWorkspaceRoot?: string | null;
  onSelectWorkspace?: (workspaceRoot: string) => void;
  executionContext?: ComposerExecutionContext;
  draftRestore?: ComposerDraftRestore | null;
  draftKey?: string;
  readDraft?: ComposerDraftReader;
  writeDraft?: ComposerDraftWriter;
  /** 附件草稿按 draftKey 读写；缺省时附件只存在组件里，切换 draftKey 也不换。 */
  readAttachmentDraft?: ComposerAttachmentDraftReader;
  writeAttachmentDraft?: ComposerAttachmentDraftWriter;
  inputHistory?: string[];
  focusRequestId?: number;
  /** 新建页运行目标行最前面的内容（Agent 选择器）；只在 surface 为 initial 时显示。 */
  initialLeading?: ReactNode;
  reviewSummary?: ComposerReviewSummary | null;
  onOpenReview?: () => void;
  models?: UsableModelView[];
  /** 外部引擎会话（Claude Code、Codex）：模型和思考由 CLI 自己管，输入框不显示模型切换，状态行只留工作目录和权限。 */
  engine?: boolean;
  /** 模型浮层顶部的一行说明（Space 里写「改的是这个 Agent 的模型…」）。 */
  modelHint?: string;
  permissionControl?: ReactNode;
  /** 替换默认的输入框占位文字（Space 演示按协调 Agent / Actor 区分）。 */
  placeholder?: string;
  /** 给了就把输入框锁住并把它当占位文字：Harness 工程师的运行记录只读（V2-03 §4.2）。 */
  readOnlyReason?: string;
  /** 替换默认的状态行（分支 · 位置 · 权限 · 上下文）；只在 followup 输入区出现。 */
  statusRow?: ReactNode;
  /** 当前会话的草稿回复批注；由上层按会话持有，发送后通过 onResponseAnnotationsChange 清空。 */
  responseAnnotations?: readonly ResponseAnnotationReference[];
  onResponseAnnotationsChange?: (next: ResponseAnnotationReference[]) => void;
  responseAnnotationNotice?: string | null;
};
