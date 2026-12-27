import { PROVIDER_DEFINITIONS, type LlmProviderId, type ProviderLogoKey } from "@actspace/shared";
import deepseek from "../../assets/provider-marks/deepseek.svg";
import moonshot from "../../assets/provider-marks/moonshot.svg";
import openrouter from "../../assets/provider-marks/openrouter.svg";
import openai from "../../assets/provider-marks/openai.svg";
import grok from "../../assets/provider-marks/grok.svg";
import mistral from "../../assets/provider-marks/mistral.svg";
import groq from "../../assets/provider-marks/groq.svg";
import alibaba from "../../assets/provider-marks/alibaba.svg";
import zai from "../../assets/provider-marks/zai.svg";
import minimax from "../../assets/provider-marks/minimax.svg";
import anthropic from "../../assets/provider-marks/anthropic.svg";
import xiaomi from "../../assets/provider-marks/xiaomi.svg";
import volcengine from "../../assets/provider-marks/volcengine.svg";
import opencode from "../../assets/provider-marks/opencode.svg";
import { cn } from "../ui/cn";

// Exact upstream marks and license provenance live next to the SVG assets.
// Monochrome marks use masks so the same geometry follows the active theme.
const MARKS: Partial<Record<ProviderLogoKey, { src: string; monochrome?: boolean }>> = {
  deepseek: { src: deepseek },
  moonshot: { src: moonshot, monochrome: true },
  openrouter: { src: openrouter, monochrome: true },
  openai: { src: openai, monochrome: true },
  grok: { src: grok, monochrome: true },
  mistral: { src: mistral },
  groq: { src: groq, monochrome: true },
  alibaba: { src: alibaba },
  zai: { src: zai, monochrome: true },
  minimax: { src: minimax, monochrome: true },
  anthropic: { src: anthropic },
  xiaomi: { src: xiaomi, monochrome: true },
  volcengine: { src: volcengine, monochrome: true },
  opencode: { src: opencode, monochrome: true },
};

/** size：md 36px（默认）、sm 32px、xs 24px；mark 是 16px 不带底色的家族标识，放在模型表的行首。 */
export function ProviderLogo({ provider, logoKey, compact = false, size }: { provider?: LlmProviderId; logoKey?: ProviderLogoKey; compact?: boolean; size?: "mark" | "xs" | "sm" | "md" }) {
  const key = logoKey ?? PROVIDER_DEFINITIONS.find((item) => item.id === provider)?.logoKey ?? "generic";
  const mark = MARKS[key];
  const resolved = size ?? (compact ? "sm" : "md");
  const box = resolved === "mark" ? "h-4 w-4"
    : resolved === "xs" ? "h-6 w-6 rounded-act-sm bg-surface-subtle"
      : resolved === "sm" ? "h-8 w-8 rounded-act-md bg-surface-subtle" : "h-9 w-9 rounded-act-md bg-surface-subtle";
  const glyph = resolved === "mark" || resolved === "xs" ? "h-3.5 w-3.5" : "h-5 w-5";
  return (
    <span data-provider-logo={mark ? key : "generic"} className={cn("grid shrink-0 place-items-center", box)} aria-hidden="true">
      {mark ? mark.monochrome ? (
        <span className={cn("block", glyph, "bg-text-main")} style={{ maskImage: `url("${mark.src}")`, WebkitMaskImage: `url("${mark.src}")`, maskSize: "contain", maskRepeat: "no-repeat", maskPosition: "center" }} />
      ) : <img src={mark.src} alt="" className={glyph} /> : (
        <svg viewBox="0 0 24 24" className={cn(glyph, "text-text-muted")} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="8" /><path d="M8 12h8M12 8v8" /></svg>
      )}
    </span>
  );
}
