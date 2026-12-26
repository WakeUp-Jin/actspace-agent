import type { ContextTextRegistration } from "@actspace/shared";
import { COMPUTER_USE_PLUGIN_ID } from "@actspace/computer-use";

const owner = { kind: "builtin", pluginId: COMPUTER_USE_PLUGIN_ID } as const;
export const TEXTS = [
  { id: "message/computer-use/capture", text: "{{action}} (delivery={{delivery}}). Window frameId={{frameId}}, {{width}}x{{height}} pixels, captured {{capturedAt}}. Verify the effect in the image. The app may ignore delivered input. Input requires current user permission and the latest live observation. Use list_frames and recall_frame to review earlier images.", variables: ["action", "delivery", "frameId", "width", "height", "capturedAt"], resident: false, owner },
  { id: "message/computer-use/recall", text: "Historical screenshot, read-only. frameId={{frameId}}, {{width}}x{{height}} pixels, captured {{capturedAt}} after {{action}} (original delivery={{delivery}}). No live action occurred. Do not use this image for input.", variables: ["action", "delivery", "frameId", "width", "height", "capturedAt"], resident: false, owner },
  { id: "message/computer-use/list", text: "History, newest first. Use recall_frame with a frameId for read-only review.\nframeId\tcapturedAt\taction\tdelivery\n{{rows}}\nnextCursor={{cursor}}", variables: ["rows", "cursor"], resident: false, owner },
  { id: "message/computer-use/invalid", text: "Invalid computer_use action. Supply only the required parameters and use an allowed key.", variables: [], resident: false, owner },
  { id: "message/computer-use/failed", text: "{{action}} failed ({{code}}, delivery={{delivery}}). {{advice}}", variables: ["action", "code", "delivery", "advice"], resident: false, owner },
  { id: "message/computer-use/no-replay", text: "Input was sent or its outcome is unknown. Do not replay. Obtain a new observation after the user restores access.", variables: [], resident: false, owner },
  { id: "message/computer-use/vision", text: "A vision-capable session model is required. Ask the user to choose one.", variables: [], resident: false, owner },
  { id: "message/computer-use/unavailable", text: "The frame or cursor is unavailable in this session. Use list_frames to locate saved frames. Never substitute another screenshot.", variables: [], resident: false, owner },
  { id: "message/computer-use/resume", text: "For input_denied or screen_denied, ask the user to check Accessibility and Screen Recording in Extensions > Plugins > Computer Use. For not_selected, use screenshot with application and purpose. For a lost target or pause, stop and ask the user to restore the window or resume.", variables: [], resident: false, owner },
  { id: "message/computer-use/background", text: "Background control requires an isolated target while the user works in another app. Wait for the user to resume, then request a fresh screenshot. Never activate the target or change modes.", variables: [], resident: false, owner },
  { id: "message/computer-use/limit", text: "The screenshot exceeds the image limit. Ask the user to reduce the window size.", variables: [], resident: false, owner },
  { id: "message/computer-use/observe", text: "Do not repeat the input. Take a fresh screenshot before deciding what to do.", variables: [], resident: false, owner },
  { id: "message/computer-use/restart", text: "The running app differs from the installed version. Ask the user to save work, quit and reopen that app. Never quit it yourself.", variables: [], resident: false, owner },
  { id: "message/computer-use/missing", text: "No unique installed app matched. Ask the user to confirm the exact name or open the intended app.", variables: [], resident: false, owner },
  { id: "message/computer-use/window", text: "No visible window appeared. Ask the user to restore one window on the current desktop and switch back to ActSpace before retrying. Do not repeat the launch.", variables: [], resident: false, owner },
  { id: "message/computer-use/stop", text: "Stop. Do not use another tool to bypass this restriction.", variables: [], resident: false, owner },
] as const satisfies readonly ContextTextRegistration[];
