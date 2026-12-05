import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { countDiff, totalDiff } from "../components/messages/plugin-edit-model";
import { UnifiedDiffLines } from "../components/messages/FileDiffBlock";

// The review producer normalizes Git output to two file headers followed by hunks.
const deletion = "--- a/description.md\n+++ b/description.md\n@@ -1,4 +0,0 @@\n----\n-mode: append\n----\n-验收标记B";
const addition = "--- a/example.txt\n+++ b/example.txt\n@@ -0,0 +1,3 @@\n+++\n++++value\n+++ b/content";

describe("review diff line counts", () => {
  it("counts all four deleted frontmatter lines", () => {
    expect(countDiff(deletion)).toEqual({ added: 0, removed: 4 });
  });

  it("counts added content beginning with ++, including file-header-like content", () => {
    expect(countDiff(addition)).toEqual({ added: 3, removed: 0 });
  });

  it("counts ordinary edits across hunks, ignoring metadata and context", () => {
    expect(countDiff("--- a/a\n+++ b/a\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n@@ -8 +8 @@\n-before\n+after\n\\ No newline at end of file")).toEqual({ added: 2, removed: 2 });
    expect(countDiff("--- a/a\n+++ b/a\n")).toEqual({ added: 0, removed: 0 });
  });

  it("counts file-header-like deletions inside hunks and skips subsequent real headers", () => {
    expect(countDiff("--- a/a\n+++ b/a\n@@ -1 +0,0 @@\n--- a/content\n--- a/b\n+++ b/b\n@@ -0,0 +1 @@\n+++ b/content")).toEqual({ added: 1, removed: 1 });
  });

  it("adds the per-file counts for the card summary", () => {
    expect(totalDiff([
      { path: "description.md", status: "deleted", baseline: "approved", diff: deletion, truncated: false },
      { path: "example.txt", status: "added", baseline: "approved", diff: addition, truncated: false },
    ])).toEqual({ added: 3, removed: 4 });
  });
});

describe("unified diff line colors", () => {
  it("leaves real headers plain and colors deleted frontmatter", () => {
    const { container } = render(<UnifiedDiffLines diff={deletion} keyPrefix="deleted" />);
    const lines = container.querySelectorAll(".diff-line");
    expect(lines[0]).not.toHaveClass("is-remove");
    expect(lines[1]).not.toHaveClass("is-add");
    expect(container.querySelectorAll(".is-remove")).toHaveLength(4);
  });

  it("colors added ++ content and headerless context diff content", () => {
    const { container, rerender } = render(<UnifiedDiffLines diff={addition} keyPrefix="added" />);
    expect(container.querySelectorAll(".is-add")).toHaveLength(3);
    rerender(<UnifiedDiffLines diff={"----\n+++ b/content\n@@ 略去 3 行 @@\n keep"} keyPrefix="context" />);
    expect(container.querySelectorAll(".is-remove")).toHaveLength(1);
    expect(container.querySelectorAll(".is-add")).toHaveLength(1);
  });
});
