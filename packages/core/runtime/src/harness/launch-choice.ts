import { chooseSelection, nextLevel, type LaunchChoice, type LaunchLevel, readApprovedState } from "@actspace/boot";

// Kept apart from `startup/launch.ts`: the agent-factory plugin (a Harness plugin, copied whole by relative imports) uses it,
// and `launch.ts` pulls in the Host's startup code.
/** The next level below `level` whose commit has not failed this startup. */
export function lowerChoice(state: Awaited<ReturnType<typeof readApprovedState>>, level: LaunchLevel, failed: ReadonlySet<string>): LaunchChoice {
  let from = nextLevel(level);
  for (;;) {
    if (from === undefined || from === "builtin") return { level: "builtin" };
    const choice = chooseSelection(state, { customDisabled: false, from });
    if (choice.selection === undefined || !failed.has(choice.selection.commit)) return choice;
    from = nextLevel(choice.level);
  }
}
