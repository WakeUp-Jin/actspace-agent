export { manifest, SPACE_BOARD_PLUGIN_ID } from "./manifest.js";
export { apply, inject, SPACE_BOARD_HOST_VIEW } from "./plugin.js";
export { SPACE_BOARD_SERVICE } from "./service-keys.js";
export {
  BOARD_DETAIL_MAX_CHARS,
  BOARD_NOTE_MAX_CHARS,
  BOARD_NOTICE_MAX_CHARS,
  BOARD_TITLE_MAX_CHARS,
  BoardManager,
  createBoardService,
  createBoardSkeleton,
  type BoardOptions,
  type BoardRecord,
} from "./service.js";
export { noticeLine, TEXTS } from "./texts.js";
export { registerBoardMethods } from "./host-methods.js";
