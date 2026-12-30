import { lazy } from "react";

/**
 * 整页 / 非首屏组件的按需加载入口（卡顿修复 R1）：首屏只需要聊天页，设置、扩展、Space、轨迹视图
 * 在第一次进入时才下载。使用处都要包 `<Suspense>`。
 */

export const SettingsPage = lazy(() => import("./settings/SettingsPage").then((module) => ({ default: module.SettingsPage })));
export const ExtensionsPage = lazy(() => import("./extensions/ExtensionsPage").then((module) => ({ default: module.ExtensionsPage })));
export const HarnessEvolutionPage = lazy(() => import("./harness-evolution/HarnessEvolutionPage").then((module) => ({ default: module.HarnessEvolutionPage })));
export const TrajectoryView = lazy(() => import("./TrajectoryView").then((module) => ({ default: module.TrajectoryView })));

export const SubagentsPanel = lazy(() => import("./right-panel/SubagentsPanel").then((module) => ({ default: module.SubagentsPanel })));

export const SpaceWorkbench = lazy(() => import("./space/SpaceWorkbench").then((module) => ({ default: module.SpaceWorkbench })));
export const SpaceRightPanel = lazy(() => import("./space/SpaceRightPanel").then((module) => ({ default: module.SpaceRightPanel })));
export const SpaceObjectMenu = lazy(() => import("./space/panel/SpaceObjectMenu").then((module) => ({ default: module.SpaceObjectMenu })));
export const SpaceTabBar = lazy(() => import("./space/tabs/SpaceTabBar").then((module) => ({ default: module.SpaceTabBar })));
export const SpaceSettingsCrumb = lazy(() => import("./space/settings/SpaceSettingsCrumb").then((module) => ({ default: module.SpaceSettingsCrumb })));
export const SpaceNameMenu = lazy(() => import("./space/tabs/SpaceNameMenu").then((module) => ({ default: module.SpaceNameMenu })));
export const ArchiveSpaceDialog = lazy(() => import("./space/dialogs/ArchiveSpaceDialog").then((module) => ({ default: module.ArchiveSpaceDialog })));
export const NewSpaceDialog = lazy(() => import("./space/dialogs/NewSpaceDialog").then((module) => ({ default: module.NewSpaceDialog })));
export const RosterPage = lazy(() => import("./space/roster/RosterPage").then((module) => ({ default: module.RosterPage })));
