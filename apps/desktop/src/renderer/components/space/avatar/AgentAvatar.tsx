import { hostIdOfServerAgent } from "@actspace/shared";
import claudeCodeLogo from "../../../assets/source-marks/claudecode.svg";
import codexLogo from "../../../assets/source-marks/codex.svg";
import { cn } from "../../ui/cn";
import { engineOfAgentId } from "../roster/engine-agent";
import { SERVER_AGENT_IMAGE, ballFor, companionFor, spaceColorAt, spaceImageFor } from "./avatar-assets";

/** 设计文档 §6 的头像尺寸档位。 */
export type SpaceAvatarSize = 16 | 18 | 22 | 40 | 48 | 56;

// 圆角取最接近边长 28% 的圆角 token；尺寸只有这几档，写成固定类免得拼动态类名。
const SQUARE_CLASS: Record<SpaceAvatarSize, string> = {
  16: "h-4 w-4 rounded-act-xs",
  18: "h-[18px] w-[18px] rounded-act-xs",
  22: "h-[22px] w-[22px] rounded-act-sm",
  40: "h-10 w-10 rounded-act-lg",
  48: "h-12 w-12 rounded-act-xl",
  56: "h-14 w-14 rounded-act-xl",
};
const ROUND_CLASS: Record<SpaceAvatarSize, string> = {
  16: "h-4 w-4 rounded-act-pill",
  18: "h-[18px] w-[18px] rounded-act-pill",
  22: "h-[22px] w-[22px] rounded-act-pill",
  40: "h-10 w-10 rounded-act-pill",
  48: "h-12 w-12 rounded-act-pill",
  56: "h-14 w-14 rounded-act-pill",
};

const AVATAR_CLASS = "relative inline-flex shrink-0";
const PLAIN_FILL_CLASS = "bg-surface-subtle";
const IMAGE_CLASS = "h-full w-full object-cover [border-radius:inherit]";

/** 头像只回答「是谁」，不随状态换色：`avatar` 是 `AgentRecord.avatar` 序号；没有序号或已删除时用 id 取一个小球。 */
export function agentImage(id: string, avatar?: number | null): string {
  if (hostIdOfServerAgent(id) !== null) return SERVER_AGENT_IMAGE;
  if (avatar === undefined || avatar === null) return ballFor(id);
  return companionFor(avatar);
}

export type AgentAvatarProps = {
  /** Agent id；取不到头像序号时用它定小球的颜色。 */
  id: string;
  /** `AgentRecord.avatar`、`SpaceMemberView.avatar`。 */
  avatar?: number | null;
  size: SpaceAvatarSize;
  /** 局部 Agent（只属于一个 Space 或一条会话）：圆形头像加虚线圈；全局的是圆角方形。 */
  local?: boolean;
  /** 已被删除：灰色占位。 */
  deleted?: boolean;
  /** 工作中：外圈转动的翡翠绿光环（space.css）。 */
  working?: boolean;
  /** 等你决定：右下角黄色脉动小点。 */
  awaiting?: boolean;
  /** 不可用（本机没装这个引擎）：灰掉。 */
  off?: boolean;
  className?: string;
};

// 两个固定的外部引擎 Agent 用官方标志当头像（id 固定，按 id 认）。Claude Code 的图形没有底：白底加描边；Codex 自带圆角底。
const ENGINE_LOGO = { "claude-code": claudeCodeLogo, codex: codexLogo } as const;
const ENGINE_FRAME_CLASS = { "claude-code": "items-center justify-center border border-line bg-surface", codex: "border border-line" } as const;

export function AgentAvatar({ id, avatar, size, local = false, deleted = false, working = false, awaiting = false, off = false, className = "" }: AgentAvatarProps) {
  const engine = deleted ? undefined : engineOfAgentId(id);
  const server = !deleted && hostIdOfServerAgent(id) !== null;
  const ring = working ? `space-avatar-working ${size <= 18 ? "space-avatar-working-sm" : size >= 40 ? "space-avatar-working-lg" : ""}` : "";
  const shape = local ? ROUND_CLASS[size] : SQUARE_CLASS[size];
  const dashed = local ? "outline outline-1 outline-offset-1 outline-dashed outline-line-strong" : "";
  const gray = deleted || off ? "grayscale opacity-60" : "";
  const dot = size >= 22 ? "size-2" : "size-1.5";
  return (
    <span className={cn(AVATAR_CLASS, shape, ring, dashed, engine ? ENGINE_FRAME_CLASS[engine] : PLAIN_FILL_CLASS, className)} data-agent-avatar={id} {...(engine ? { "data-engine-logo": engine } : {})} {...(server ? { "data-server-avatar": "" } : {})} aria-hidden="true">
      {engine ? (
        <img className={cn(engine === "claude-code" ? "h-[66%] w-[66%]" : "h-full w-full [border-radius:inherit]", gray)} src={ENGINE_LOGO[engine]} alt="" draggable={false} />
      ) : (
        <img className={cn(IMAGE_CLASS, gray)} src={deleted ? ballFor(id) : agentImage(id, avatar)} alt="" draggable={false} />
      )}
      {awaiting ? <span className={cn("absolute -bottom-px -right-px", dot, "rounded-act-pill border border-surface bg-warning motion-safe:animate-pulse")} /> : null}
    </span>
  );
}

/** Space 的头像：`SpaceRecord.avatar` / `SpaceSummary.avatar` 是序号，按序从 6 个底色里取。 */
export function SpaceAvatar({ avatar, size, className = "" }: { avatar: number; size: SpaceAvatarSize; className?: string }) {
  return (
    <span className={cn(AVATAR_CLASS, PLAIN_FILL_CLASS, SQUARE_CLASS[size], className)} aria-hidden="true">
      <img className={IMAGE_CLASS} src={spaceImageFor(spaceColorAt(avatar))} alt="" draggable={false} />
    </span>
  );
}
