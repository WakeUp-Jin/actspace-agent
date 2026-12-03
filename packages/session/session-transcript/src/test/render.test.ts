import { expect, it } from "vitest";
import * as journal from "@actspace/session-journal";
import * as render from "../render.js";
import * as transcript from "../index.js";

it("keeps the original render and package exports as the journal's pure renderer", () => {
  for (const name of ["EMPTY_TRANSCRIPT", "foldTranscript", "formatTime", "inheritedThroughSeq", "reduceSubagentFacts", "reduceTranscript", "renderTranscript"] as const) {
    expect(render[name], name).toBe(journal[name]);
    expect(transcript[name], name).toBe(journal[name]);
  }
});
