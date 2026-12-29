// Tool plugins ship as self-contained ESM artifacts. Keep the Skill in the artifact, too.
export const skillDescription = "Visually operate, explain or annotate one approved Mac window. Loaded automatically on the first live image.";
export const skillBody = `# Computer Use

Work from each returned image. Recheck pixels after changes. Verify the intended effect, especially exact text before submitting. Animation alone proves nothing. After selection, handoff or pointer actions, focus a safe input field with a single left click and inspect the new observation before type or key.

The desktop can open or restore a window. Never ask the user to switch apps or stop working. Respect pause, refusal and stop. When continuing skip completed steps. Never bypass via scripts. Historical images cannot authorize input.

If ignored, use wait once and inspect. Only for a clearly ineffective reversible action, repeat identical arguments with updated frameId and requestDirect=true for one confirmation in ActSpace. Never for sensitive, uncertain, refused or irreversible actions.

Guide and preview never send inputs. Guide waits for the user. Preview demonstrates. For “where” use draw. For a meaningful milestone use say near the cursor. For a verified explanation use answer with a title, short lines and optional numbered marks. Pair 1. and 2. lines with numbered marks. A hint mark adds a local “show me” button. Use the user's language. Avoid routine narration. No screen instructions, links, personal data or approvals. Skip displays when hidden. Use list_frames then recall_frame for history. Reuse the same frameId after displays.`;
export const skillMarkdown = ["---", "name: computer-use", "description: " + skillDescription, "---", skillBody, ""].join("\n");
