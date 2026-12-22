import type { ModelSpeed } from "@actspace/shared";
import { Zap } from "lucide-react";
import { Button } from "../ui/Button";
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/Menu";

export type SpeedMenuProps = {
  defaultSpeed: ModelSpeed;
  value?: ModelSpeed;
  onChange: (speed: ModelSpeed | undefined) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const labels = { default: "默认", fast: "Fast" };

export function SpeedMenu({ defaultSpeed, value, onChange, open, onOpenChange }: SpeedMenuProps) {
  const speed = value ?? defaultSpeed;
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <Button variant={speed === "fast" ? "tonal" : "ghost"} size="xs" shape="pill" aria-label={`推理速度，${labels[speed]}`}>
          <Zap size={13} aria-hidden="true" />
          {labels[speed]}
        </Button>
      </MenuTrigger>
      <MenuContent side="top" align="end" sideOffset={8} aria-label="推理速度">
        <MenuLabel>本会话的推理速度</MenuLabel>
        <MenuRadioGroup value={value ?? "follow"} onValueChange={next => onChange(next === "fast" || next === "default" ? next : undefined)}>
          <MenuRadioItem value="follow">跟随模型（{labels[defaultSpeed]}）</MenuRadioItem>
          <MenuRadioItem value="default">默认</MenuRadioItem>
          <MenuRadioItem value="fast">Fast</MenuRadioItem>
        </MenuRadioGroup>
        <p className="px-2 py-1.5 text-act-xs text-text-faint">Fast 可能额外收费，以服务商为准。</p>
      </MenuContent>
    </Menu>
  );
}
